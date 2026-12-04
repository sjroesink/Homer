#include "homer_dock.h"

#include <math.h>
#include <string.h>
#include "bsp/esp-box-3.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "homer_net.h"
#include "homer_ui.h"

static const char *TAG = "homer_dock";

// In esp-box-3 BSP, BSP_I2C_NUM defaults to 1 (internal bus GPIO 8/18),
// so the Sensor Dock / PMOD1 I2C bus (GPIO 41/40) is the OTHER I2C peripheral!
#if BSP_I2C_NUM == 1
#define DOCK_I2C_PORT      I2C_NUM_0
#else
#define DOCK_I2C_PORT      I2C_NUM_1
#endif
#define DOCK_I2C_SDA_GPIO  GPIO_NUM_41
#define DOCK_I2C_SCL_GPIO  GPIO_NUM_40
#define DOCK_RADAR_GPIO    GPIO_NUM_21

#define AHT30_I2C_ADDR     0x38
#define AT581X_I2C_ADDR    0x28

static homer_dock_caps_t s_caps = {0};
static i2c_master_bus_handle_t s_dock_bus = NULL;
static i2c_master_dev_handle_t s_aht30_dev = NULL;

static bool aht30_read(float *out_temp_c, float *out_hum_pct)
{
    if (!s_aht30_dev) return false;
    uint8_t cmd[3] = {0xAC, 0x33, 0x00};
    if (i2c_master_transmit(s_aht30_dev, cmd, sizeof(cmd), 100) != ESP_OK) {
        return false;
    }
    vTaskDelay(pdMS_TO_TICKS(85));

    uint8_t data[6] = {0};
    if (i2c_master_receive(s_aht30_dev, data, sizeof(data), 100) != ESP_OK) {
        return false;
    }
    // Bit 7 of status byte indicates busy
    if ((data[0] & 0x80) != 0) {
        return false;
    }

    uint32_t raw_hum = ((uint32_t)data[1] << 12) | ((uint32_t)data[2] << 4) | ((uint32_t)data[3] >> 4);
    uint32_t raw_temp = (((uint32_t)data[3] & 0x0F) << 16) | ((uint32_t)data[4] << 8) | (uint32_t)data[5];

    float hum = ((float)raw_hum * 100.0f) / 1048576.0f;
    float temp = (((float)raw_temp * 200.0f) / 1048576.0f) - 50.0f;

    if (!isfinite(hum) || !isfinite(temp) || temp < -30.0f || temp > 85.0f || hum < 0.0f || hum > 100.0f) {
        return false;
    }
    *out_temp_c = temp;
    *out_hum_pct = hum;
    return true;
}

static void dock_sensor_task(void *arg)
{
    (void)arg;
    bool last_presence = false;
    bool presence_inited = false;
    int64_t last_aht_us = -30LL * 1000000LL; // sample promptly on boot
    float last_temp = 0.0f;
    float last_hum = 0.0f;
    bool has_climate = false;

    while (true) {
        int64_t now_us = esp_timer_get_time();
        bool changed = false;

        if (s_caps.has_radar) {
            bool present = (gpio_get_level(DOCK_RADAR_GPIO) == 1);
            if (!presence_inited || present != last_presence) {
                presence_inited = true;
                last_presence = present;
                changed = true;
                ESP_LOGI(TAG, "Radar presence: %s", present ? "PRESENT" : "CLEAR");
                homer_ui_set_presence(present);
            } else if (present) {
                homer_ui_set_presence(true);
            }
        }

        if (s_caps.has_temp_humidity && (now_us - last_aht_us) >= 30LL * 1000000LL) {
            last_aht_us = now_us;
            float t = 0.0f, h = 0.0f;
            if (aht30_read(&t, &h)) {
                last_temp = t;
                last_hum = h;
                has_climate = true;
                changed = true;
                homer_ui_set_local_temp(t);
                ESP_LOGI(TAG, "AHT30 climate: %.1f C, %.1f %%", t, h);
            }
        }

        if (changed && homer_net_is_bridge_connected()) {
            homer_net_send_sensor_telemetry(
                has_climate,
                last_temp,
                last_hum,
                s_caps.has_radar,
                last_presence
            );
        }

        vTaskDelay(pdMS_TO_TICKS(250));
    }
}

void homer_dock_init(void)
{
    memset(&s_caps, 0, sizeof(s_caps));

    // Reuse I2C_NUM_1 bus if BSP already initialized it on GPIO 41/40, otherwise create it
    esp_err_t err = i2c_master_get_bus_handle(DOCK_I2C_PORT, &s_dock_bus);
    if (err != ESP_OK || s_dock_bus == NULL) {
        i2c_master_bus_config_t bus_cfg = {
            .i2c_port = DOCK_I2C_PORT,
            .sda_io_num = DOCK_I2C_SDA_GPIO,
            .scl_io_num = DOCK_I2C_SCL_GPIO,
            .clk_source = I2C_CLK_SRC_DEFAULT,
            .glitch_ignore_cnt = 7,
            .flags.enable_internal_pullup = true,
        };
        err = i2c_new_master_bus(&bus_cfg, &s_dock_bus);
        if (err != ESP_OK) {
            ESP_LOGW(TAG, "Could not acquire dock I2C bus (err=%d); assuming standard dock", (int)err);
            return;
        }
    }

    bool found_aht30 = (i2c_master_probe(s_dock_bus, AHT30_I2C_ADDR, 50) == ESP_OK);
    bool found_radar = (i2c_master_probe(s_dock_bus, AT581X_I2C_ADDR, 50) == ESP_OK);

    s_caps.has_temp_humidity = found_aht30;
    s_caps.has_radar = found_radar;
    s_caps.is_sensor_dock = found_aht30 || found_radar;
    s_caps.has_ir_tx = s_caps.is_sensor_dock;
    s_caps.has_ir_rx = s_caps.is_sensor_dock;

    ESP_LOGI(
        TAG,
        "Dock detected: %s (AHT30=%d, AT581X=%d, IR=%d)",
        s_caps.is_sensor_dock ? "sensor" : "standard",
        found_aht30 ? 1 : 0,
        found_radar ? 1 : 0,
        s_caps.has_ir_tx ? 1 : 0
    );

    if (found_aht30) {
        i2c_device_config_t dev_cfg = {
            .dev_addr_length = I2C_ADDR_BIT_LEN_7,
            .device_address = AHT30_I2C_ADDR,
            .scl_speed_hz = 100000,
        };
        if (i2c_master_bus_add_device(s_dock_bus, &dev_cfg, &s_aht30_dev) != ESP_OK) {
            ESP_LOGW(TAG, "Failed to attach AHT30 I2C device");
            s_aht30_dev = NULL;
            s_caps.has_temp_humidity = false;
        }
    }

    if (found_radar) {
        gpio_config_t radar_gpio = {
            .pin_bit_mask = 1ULL << DOCK_RADAR_GPIO,
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_PULLUP_ENABLE,
            .pull_down_en = GPIO_PULLDOWN_DISABLE,
            .intr_type = GPIO_INTR_DISABLE,
        };
        gpio_config(&radar_gpio);
    }

    if (s_caps.has_radar || s_caps.has_temp_humidity) {
        xTaskCreatePinnedToCore(dock_sensor_task, "homer_dock", 3072, NULL, 2, NULL, 0);
    }
}

void homer_dock_get_caps(homer_dock_caps_t *out_caps)
{
    if (out_caps) {
        *out_caps = s_caps;
    }
}

const char *homer_dock_get_type_str(void)
{
    return s_caps.is_sensor_dock ? "sensor" : "standard";
}
