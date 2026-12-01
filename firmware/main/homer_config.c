#include "homer_config.h"

#include <stdio.h>
#include <string.h>
#include "cJSON.h"
#include "driver/usb_serial_jtag.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "nvs.h"
#include "nvs_flash.h"

static const char *TAG = "homer_cfg";
static const char *NVS_NS = "homer_cfg";

static homer_config_t s_cfg;
static SemaphoreHandle_t s_cfg_mutex = NULL;
static homer_config_updated_cb_t s_on_updated = NULL;

static void load_str(nvs_handle_t h, const char *key, char *dst, size_t max_len, const char *fallback)
{
    size_t len = max_len;
    if (nvs_get_str(h, key, dst, &len) != ESP_OK) {
        strncpy(dst, fallback, max_len - 1);
        dst[max_len - 1] = '\0';
    }
}

esp_err_t homer_config_init(homer_config_t *out_cfg)
{
    if (!s_cfg_mutex) {
        s_cfg_mutex = xSemaphoreCreateMutex();
    }

    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    memset(&s_cfg, 0, sizeof(s_cfg));

    uint8_t mac[6] = {0};
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(s_cfg.device_id, sizeof(s_cfg.device_id), "box3-%02x%02x%02x", mac[3], mac[4], mac[5]);

    nvs_handle_t h;
    if (nvs_open(NVS_NS, NVS_READONLY, &h) == ESP_OK) {
        load_str(h, "wifi_ssid", s_cfg.wifi_ssid, sizeof(s_cfg.wifi_ssid), "");
        load_str(h, "wifi_pass", s_cfg.wifi_pass, sizeof(s_cfg.wifi_pass), "");
        load_str(h, "bridge_url", s_cfg.bridge_url, sizeof(s_cfg.bridge_url), "");
        load_str(h, "device_name", s_cfg.device_name, sizeof(s_cfg.device_name), "Homer BOX-3");
        load_str(h, "device_tok", s_cfg.device_token, sizeof(s_cfg.device_token), "");
        nvs_close(h);
    } else {
        strncpy(s_cfg.device_name, "Homer BOX-3", sizeof(s_cfg.device_name) - 1);
    }

    s_cfg.configured = (strlen(s_cfg.wifi_ssid) > 0 && strlen(s_cfg.bridge_url) > 0);
    if (out_cfg) {
        *out_cfg = s_cfg;
    }
    ESP_LOGI(TAG, "Loaded config: device_id=%s configured=%d", s_cfg.device_id, s_cfg.configured);
    return ESP_OK;
}

esp_err_t homer_config_save(const homer_config_t *cfg)
{
    if (!cfg) return ESP_ERR_INVALID_ARG;

    nvs_handle_t h;
    esp_err_t err = nvs_open(NVS_NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;

    nvs_set_str(h, "wifi_ssid", cfg->wifi_ssid);
    nvs_set_str(h, "wifi_pass", cfg->wifi_pass);
    nvs_set_str(h, "bridge_url", cfg->bridge_url);
    nvs_set_str(h, "device_name", cfg->device_name);
    nvs_set_str(h, "device_tok", cfg->device_token);
    err = nvs_commit(h);
    nvs_close(h);

    if (err == ESP_OK && s_cfg_mutex) {
        xSemaphoreTake(s_cfg_mutex, portMAX_DELAY);
        char saved_id[32];
        strncpy(saved_id, s_cfg.device_id, sizeof(saved_id) - 1);
        saved_id[sizeof(saved_id) - 1] = '\0';
        s_cfg = *cfg;
        strncpy(s_cfg.device_id, saved_id, sizeof(s_cfg.device_id) - 1);
        s_cfg.configured = (strlen(s_cfg.wifi_ssid) > 0 && strlen(s_cfg.bridge_url) > 0);
        xSemaphoreGive(s_cfg_mutex);
    }
    return err;
}

void homer_config_get(homer_config_t *out_cfg)
{
    if (!out_cfg) return;
    if (s_cfg_mutex) {
        xSemaphoreTake(s_cfg_mutex, portMAX_DELAY);
        *out_cfg = s_cfg;
        xSemaphoreGive(s_cfg_mutex);
    } else {
        *out_cfg = s_cfg;
    }
}

static bool s_usb_jtag_installed = false;

void homer_serial_emit_status(const char *status, const char *message, const char *ip)
{
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "status", status);
    cJSON_AddStringToObject(root, "device_id", s_cfg.device_id);
    if (message) cJSON_AddStringToObject(root, "message", message);
    if (ip) cJSON_AddStringToObject(root, "ip", ip);

    char *json_str = cJSON_PrintUnformatted(root);
    if (json_str) {
        if (s_usb_jtag_installed) {
            usb_serial_jtag_write_bytes(json_str, strlen(json_str), pdMS_TO_TICKS(100));
            usb_serial_jtag_write_bytes("\n", 1, pdMS_TO_TICKS(100));
        } else {
            printf("%s\n", json_str);
            fflush(stdout);
        }
        free(json_str);
    }
    cJSON_Delete(root);
}

static void handle_serial_line(const char *line)
{
    cJSON *root = cJSON_Parse(line);
    if (!root) return;

    cJSON *cmd = cJSON_GetObjectItem(root, "cmd");
    if (cJSON_IsString(cmd) && strcmp(cmd->valuestring, "provision") == 0) {
        cJSON *ssid = cJSON_GetObjectItem(root, "wifi_ssid");
        cJSON *pass = cJSON_GetObjectItem(root, "wifi_pass");
        cJSON *url = cJSON_GetObjectItem(root, "bridge_url");
        cJSON *name = cJSON_GetObjectItem(root, "device_name");
        cJSON *tok = cJSON_GetObjectItem(root, "device_token");

        if (!cJSON_IsString(ssid) || strlen(ssid->valuestring) == 0 ||
            !cJSON_IsString(url) || strlen(url->valuestring) == 0) {
            homer_serial_emit_status("error", "wifi_ssid and bridge_url are required", NULL);
            cJSON_Delete(root);
            return;
        }

        homer_config_t next;
        homer_config_get(&next);
        strncpy(next.wifi_ssid, ssid->valuestring, sizeof(next.wifi_ssid) - 1);
        strncpy(next.wifi_pass, cJSON_IsString(pass) ? pass->valuestring : "", sizeof(next.wifi_pass) - 1);
        strncpy(next.bridge_url, url->valuestring, sizeof(next.bridge_url) - 1);
        if (cJSON_IsString(name) && strlen(name->valuestring) > 0) {
            strncpy(next.device_name, name->valuestring, sizeof(next.device_name) - 1);
        }
        strncpy(next.device_token, cJSON_IsString(tok) ? tok->valuestring : "", sizeof(next.device_token) - 1);

        if (homer_config_save(&next) == ESP_OK) {
            homer_serial_emit_status("ok", "Configuration saved to NVS", NULL);
            if (s_on_updated) {
                homer_config_get(&next);
                s_on_updated(&next);
            }
        } else {
            homer_serial_emit_status("error", "Failed to save configuration to NVS", NULL);
        }
    }

    cJSON_Delete(root);
}

static void serial_provisioning_task(void *arg)
{
    (void)arg;
    usb_serial_jtag_driver_config_t usb_cfg = {
        .rx_buffer_size = 1024,
        .tx_buffer_size = 1024,
    };
    if (usb_serial_jtag_driver_install(&usb_cfg) == ESP_OK) {
        s_usb_jtag_installed = true;
    }

    char line_buf[512];
    size_t pos = 0;
    uint8_t ch = 0;

    while (true) {
        int n = usb_serial_jtag_read_bytes(&ch, 1, pdMS_TO_TICKS(100));
        if (n <= 0) continue;

        if (ch == '\n' || ch == '\r') {
            if (pos > 0) {
                line_buf[pos] = '\0';
                handle_serial_line(line_buf);
                pos = 0;
            }
        } else if (pos + 1 < sizeof(line_buf)) {
            line_buf[pos++] = (char)ch;
        }
    }
}

void homer_serial_provisioning_start(homer_config_updated_cb_t on_updated)
{
    s_on_updated = on_updated;
    xTaskCreate(serial_provisioning_task, "homer_prov", 4096, NULL, 4, NULL);
}
