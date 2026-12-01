#include "homer_ir.h"

#include <stdlib.h>
#include <string.h>
#include "driver/gpio.h"
#include "driver/rmt_rx.h"
#include "driver/rmt_tx.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "homer_net.h"

static const char *TAG = "homer_ir";

#define IR_CTRL_GPIO      GPIO_NUM_44 // Active-LOW IR TX enable MOSFET on BOX-3 Sensor Dock
#define IR_TX_GPIO        GPIO_NUM_39
#define IR_RX_GPIO        GPIO_NUM_38
#define IR_RESOLUTION_HZ  1000000 // 1 MHz = 1 us per tick

static bool s_ir_ctrl_ready = false;

static void ensure_ir_ctrl_enabled(void)
{
    if (s_ir_ctrl_ready) return;
    gpio_config_t io_conf = {
        .pin_bit_mask = 1ULL << IR_CTRL_GPIO,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&io_conf);
    gpio_set_level(IR_CTRL_GPIO, 0); // Enable IR TX driver on Sensor Dock
    s_ir_ctrl_ready = true;
}

static SemaphoreHandle_t s_tx_mutex = NULL;
static rmt_channel_handle_t s_tx_chan = NULL;
static rmt_encoder_handle_t s_copy_encoder = NULL;
static uint32_t s_cur_carrier_hz = 0;

static volatile bool s_learning = false;

static esp_err_t ensure_tx_initialized(uint32_t carrier_hz)
{
    if (!s_tx_mutex) {
        s_tx_mutex = xSemaphoreCreateMutex();
        if (!s_tx_mutex) return ESP_ERR_NO_MEM;
    }

    if (!s_tx_chan) {
        ensure_ir_ctrl_enabled();
        rmt_tx_channel_config_t tx_cfg = {
            .clk_src = RMT_CLK_SRC_DEFAULT,
            .gpio_num = IR_TX_GPIO,
            .mem_block_symbols = 64,
            .resolution_hz = IR_RESOLUTION_HZ,
            .trans_queue_depth = 2,
        };
        esp_err_t err = rmt_new_tx_channel(&tx_cfg, &s_tx_chan);
        if (err != ESP_OK) {
            ESP_LOGE(TAG, "rmt_new_tx_channel failed: %s", esp_err_to_name(err));
            return err;
        }

        rmt_copy_encoder_config_t enc_cfg = {};
        err = rmt_new_copy_encoder(&enc_cfg, &s_copy_encoder);
        if (err != ESP_OK) {
            rmt_del_channel(s_tx_chan);
            s_tx_chan = NULL;
            return err;
        }

        rmt_carrier_config_t carrier_cfg = {
            .frequency_hz = carrier_hz,
            .duty_cycle = 0.33f,
            .flags = {
                .polarity_active_low = false,
                .always_on = false,
            },
        };
        ESP_ERROR_CHECK_WITHOUT_ABORT(rmt_apply_carrier(s_tx_chan, &carrier_cfg));
        s_cur_carrier_hz = carrier_hz;

        err = rmt_enable(s_tx_chan);
        if (err != ESP_OK) {
            rmt_del_encoder(s_copy_encoder);
            rmt_del_channel(s_tx_chan);
            s_copy_encoder = NULL;
            s_tx_chan = NULL;
            return err;
        }
    } else if (s_cur_carrier_hz != carrier_hz) {
        rmt_disable(s_tx_chan);
        rmt_carrier_config_t carrier_cfg = {
            .frequency_hz = carrier_hz,
            .duty_cycle = 0.33f,
            .flags = {
                .polarity_active_low = false,
                .always_on = false,
            },
        };
        rmt_apply_carrier(s_tx_chan, &carrier_cfg);
        rmt_enable(s_tx_chan);
        s_cur_carrier_hz = carrier_hz;
    }

    return ESP_OK;
}

esp_err_t homer_ir_send(uint32_t carrier_hz, const uint16_t *timings_us, size_t count, int repeats)
{
    if (!timings_us || count < 2) return ESP_ERR_INVALID_ARG;
    if (carrier_hz < 20000 || carrier_hz > 80000) carrier_hz = 38000;
    if (repeats < 1) repeats = 1;
    if (repeats > 10) repeats = 10;

    if (!s_tx_mutex) {
        s_tx_mutex = xSemaphoreCreateMutex();
        if (!s_tx_mutex) return ESP_ERR_NO_MEM;
    }

    if (xSemaphoreTake(s_tx_mutex, pdMS_TO_TICKS(1500)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    esp_err_t err = ensure_tx_initialized(carrier_hz);
    if (err != ESP_OK) {
        xSemaphoreGive(s_tx_mutex);
        return err;
    }

    size_t sym_count = (count + 1) / 2;
    rmt_symbol_word_t *symbols = (rmt_symbol_word_t *)heap_caps_calloc(
        sym_count, sizeof(rmt_symbol_word_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
    );
    if (!symbols) {
        symbols = (rmt_symbol_word_t *)calloc(sym_count, sizeof(rmt_symbol_word_t));
    }
    if (!symbols) {
        xSemaphoreGive(s_tx_mutex);
        return ESP_ERR_NO_MEM;
    }

    for (size_t i = 0; i < sym_count; i++) {
        uint16_t mark = timings_us[i * 2];
        uint16_t space = (i * 2 + 1 < count) ? timings_us[i * 2 + 1] : 10000;
        if (mark > 32767) mark = 32767;
        if (space > 32767) space = 32767;
        symbols[i].level0 = 1;
        symbols[i].duration0 = mark;
        symbols[i].level1 = 0;
        symbols[i].duration1 = space;
    }

    rmt_transmit_config_t tx_cfg = {
        .loop_count = 0,
    };

    for (int r = 0; r < repeats; r++) {
        err = rmt_transmit(
            s_tx_chan,
            s_copy_encoder,
            symbols,
            sym_count * sizeof(rmt_symbol_word_t),
            &tx_cfg
        );
        if (err == ESP_OK) {
            rmt_tx_wait_all_done(s_tx_chan, pdMS_TO_TICKS(500));
        }
        if (r + 1 < repeats) {
            vTaskDelay(pdMS_TO_TICKS(45));
        }
    }

    ESP_LOGI(TAG, "IR TX sent %u symbols @ %lu Hz (repeats=%d)", (unsigned)sym_count, (unsigned long)carrier_hz, repeats);
    free(symbols);
    xSemaphoreGive(s_tx_mutex);
    return err;
}

typedef struct {
    char request_id[64];
    int timeout_ms;
} ir_learn_params_t;

static bool IRAM_ATTR ir_rx_done_cb(
    rmt_channel_handle_t channel,
    const rmt_rx_done_event_data_t *edata,
    void *user_data
)
{
    (void)channel;
    BaseType_t high_task_wakeup = pdFALSE;
    QueueHandle_t q = (QueueHandle_t)user_data;
    xQueueSendFromISR(q, edata, &high_task_wakeup);
    return high_task_wakeup == pdTRUE;
}

static void ir_learn_task(void *arg)
{
    ir_learn_params_t *p = (ir_learn_params_t *)arg;
    QueueHandle_t rx_q = xQueueCreate(1, sizeof(rmt_rx_done_event_data_t));
    rmt_channel_handle_t rx_chan = NULL;
    rmt_symbol_word_t *raw_syms = (rmt_symbol_word_t *)calloc(256, sizeof(rmt_symbol_word_t));

    bool ok = false;
    const char *reason = "init_failed";
    uint16_t *timings = NULL;
    size_t timing_count = 0;

    if (rx_q && raw_syms) {
        rmt_rx_channel_config_t rx_cfg = {
            .clk_src = RMT_CLK_SRC_DEFAULT,
            .resolution_hz = IR_RESOLUTION_HZ,
            .mem_block_symbols = 64,
            .gpio_num = IR_RX_GPIO,
        };
        if (rmt_new_rx_channel(&rx_cfg, &rx_chan) == ESP_OK) {
            rmt_rx_event_callbacks_t cbs = {
                .on_recv_done = ir_rx_done_cb,
            };
            rmt_rx_register_event_callbacks(rx_chan, &cbs, rx_q);
            if (rmt_enable(rx_chan) == ESP_OK) {
                rmt_receive_config_t recv_cfg = {
                    .signal_range_min_ns = 1250,
                    .signal_range_max_ns = 12000000, // 12ms idle ends frame
                };
                if (rmt_receive(rx_chan, raw_syms, 256 * sizeof(rmt_symbol_word_t), &recv_cfg) == ESP_OK) {
                    ESP_LOGI(TAG, "IR RX learning active on GPIO 38 for %d ms...", p->timeout_ms);
                    rmt_rx_done_event_data_t rx_data;
                    if (xQueueReceive(rx_q, &rx_data, pdMS_TO_TICKS(p->timeout_ms)) == pdTRUE &&
                        rx_data.num_symbols >= 4) {
                        timings = (uint16_t *)calloc(rx_data.num_symbols * 2, sizeof(uint16_t));
                        if (timings) {
                            for (size_t i = 0; i < rx_data.num_symbols; i++) {
                                uint16_t d0 = rx_data.received_symbols[i].duration0;
                                uint16_t d1 = rx_data.received_symbols[i].duration1;
                                if (d0 > 0) timings[timing_count++] = d0;
                                if (d1 > 0) timings[timing_count++] = d1;
                            }
                            if (timing_count >= 4) {
                                ok = true;
                                reason = NULL;
                                ESP_LOGI(TAG, "IR RX learned %u pulse timings!", (unsigned)timing_count);
                            } else {
                                reason = "too_short";
                            }
                        }
                    } else {
                        reason = "timeout";
                    }
                }
                rmt_disable(rx_chan);
            }
            rmt_del_channel(rx_chan);
        }
    }

    homer_net_send_ir_learned(p->request_id, ok, 38000, timings, timing_count, reason);

    if (timings) free(timings);
    if (raw_syms) free(raw_syms);
    if (rx_q) vQueueDelete(rx_q);
    free(p);
    s_learning = false;
    vTaskDelete(NULL);
}

esp_err_t homer_ir_learn_async(const char *request_id, int timeout_ms)
{
    if (s_learning) {
        homer_net_send_ir_learned(request_id, false, 38000, NULL, 0, "busy");
        return ESP_ERR_INVALID_STATE;
    }

    ir_learn_params_t *p = (ir_learn_params_t *)calloc(1, sizeof(ir_learn_params_t));
    if (!p) return ESP_ERR_NO_MEM;
    if (request_id) {
        strncpy(p->request_id, request_id, sizeof(p->request_id) - 1);
    }
    p->timeout_ms = (timeout_ms >= 1000 && timeout_ms <= 30000) ? timeout_ms : 10000;

    s_learning = true;
    if (xTaskCreatePinnedToCore(ir_learn_task, "homer_ir_rx", 4096, p, 3, NULL, 0) != pdPASS) {
        free(p);
        s_learning = false;
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}
