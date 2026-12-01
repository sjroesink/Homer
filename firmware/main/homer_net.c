#include "homer_net.h"

#include <stdio.h>
#include <string.h>
#include "cJSON.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_websocket_client.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "homer_ui.h"

static const char *TAG = "homer_net";

static esp_websocket_client_handle_t s_ws = NULL;
static bool s_wifi_should_connect = false;
static bool s_wifi_connected = false;
static bool s_ws_connected = false;
static homer_net_pcm_rx_cb_t s_on_tts_pcm = NULL;
static homer_net_chime_cb_t s_on_chime = NULL;
static char s_text_buf[1024];
static size_t s_text_len = 0;

static void start_websocket_client(void);

static void send_json(cJSON *obj)
{
    if (!s_ws || !s_ws_connected) return;
    char *str = cJSON_PrintUnformatted(obj);
    if (str) {
        esp_websocket_client_send_text(s_ws, str, (int)strlen(str), pdMS_TO_TICKS(200));
        free(str);
    }
}

static void send_hello(void)
{
    homer_config_t cfg;
    homer_config_get(&cfg);

    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "hello");
    cJSON_AddStringToObject(root, "deviceId", cfg.device_id);
    cJSON_AddStringToObject(root, "name", cfg.device_name);
    cJSON_AddStringToObject(root, "firmwareVersion", HOMER_FW_VERSION);
    cJSON_AddStringToObject(root, "board", "esp32-s3-box-3");
    cJSON_AddNumberToObject(root, "sampleRate", 16000);
    if (strlen(cfg.device_token) > 0) {
        cJSON_AddStringToObject(root, "token", cfg.device_token);
    }
    send_json(root);
    cJSON_Delete(root);
}

static void handle_ws_json(const char *json_str)
{
    cJSON *root = cJSON_Parse(json_str);
    if (!root) return;

    cJSON *type = cJSON_GetObjectItem(root, "type");
    if (cJSON_IsString(type) && strcmp(type->valuestring, "ui_state") == 0) {
        cJSON *st = cJSON_GetObjectItem(root, "state");
        cJSON *title = cJSON_GetObjectItem(root, "title");
        cJSON *sub = cJSON_GetObjectItem(root, "subtitle");
        cJSON *lat = cJSON_GetObjectItem(root, "latencyMs");
        cJSON *chime = cJSON_GetObjectItem(root, "chime");

        homer_ui_state_t ui_st = HOMER_UI_IDLE;
        if (cJSON_IsString(st)) {
            if (strcmp(st->valuestring, "listening") == 0) ui_st = HOMER_UI_LISTENING;
            else if (strcmp(st->valuestring, "processing") == 0) ui_st = HOMER_UI_PROCESSING;
            else if (strcmp(st->valuestring, "success") == 0) ui_st = HOMER_UI_SUCCESS;
            else if (strcmp(st->valuestring, "error") == 0) ui_st = HOMER_UI_ERROR;
            else if (strcmp(st->valuestring, "muted") == 0) ui_st = HOMER_UI_MUTED;
        }

        homer_ui_set_state(
            ui_st,
            cJSON_IsString(title) ? title->valuestring : NULL,
            cJSON_IsString(sub) ? sub->valuestring : NULL,
            cJSON_IsNumber(lat) ? (int)lat->valuedouble : 0
        );

        if (cJSON_IsString(chime) && s_on_chime) {
            s_on_chime(chime->valuestring);
        }
    }

    cJSON_Delete(root);
}

static void ws_event_handler(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data)
{
    (void)handler_args;
    (void)base;
    esp_websocket_event_data_t *data = (esp_websocket_event_data_t *)event_data;

    switch (event_id) {
        case WEBSOCKET_EVENT_CONNECTED:
            ESP_LOGI(TAG, "Connected to Homer Bridge");
            s_ws_connected = true;
            homer_ui_set_connection_status(s_wifi_connected, true);
            homer_ui_set_state(HOMER_UI_IDLE, "Say \"Hi ESP\"", "Connected to Homer", 0);
            send_hello();
            homer_serial_emit_status("bridge_connected", "Connected to Homer Bridge", NULL);
            break;

        case WEBSOCKET_EVENT_DISCONNECTED:
            ESP_LOGW(TAG, "Disconnected from Homer Bridge");
            s_ws_connected = false;
            homer_ui_set_connection_status(s_wifi_connected, false);
            break;

        case WEBSOCKET_EVENT_DATA:
            if (data->op_code == 0x02) {
                // Binary 16kHz mono PCM TTS frame
                if (s_on_tts_pcm && data->data_len > 0) {
                    s_on_tts_pcm((const uint8_t *)data->data_ptr, (size_t)data->data_len);
                }
            } else if (data->op_code == 0x01 || data->op_code == 0x00) {
                if (data->payload_offset == 0) {
                    s_text_len = 0;
                }
                if (s_text_len + (size_t)data->data_len < sizeof(s_text_buf)) {
                    memcpy(s_text_buf + s_text_len, data->data_ptr, (size_t)data->data_len);
                    s_text_len += (size_t)data->data_len;
                    s_text_buf[s_text_len] = '\0';
                }
                if (data->payload_offset + data->data_len >= data->payload_len) {
                    handle_ws_json(s_text_buf);
                    s_text_len = 0;
                }
            }
            break;

        default:
            break;
    }
}

static void start_websocket_client(void)
{
    homer_config_t cfg;
    homer_config_get(&cfg);
    if (strlen(cfg.bridge_url) == 0) return;

    if (s_ws) {
        esp_websocket_client_stop(s_ws);
        esp_websocket_client_destroy(s_ws);
        s_ws = NULL;
        s_ws_connected = false;
    }

    esp_websocket_client_config_t ws_cfg = {
        .uri = cfg.bridge_url,
        .reconnect_timeout_ms = 3000,
        .network_timeout_ms = 5000,
        .buffer_size = 4096,
    };
    s_ws = esp_websocket_client_init(&ws_cfg);
    esp_websocket_register_events(s_ws, WEBSOCKET_EVENT_ANY, ws_event_handler, NULL);
    esp_websocket_client_start(s_ws);
}

static void wifi_event_handler(void *arg, esp_event_base_t event_base, int32_t event_id, void *event_data)
{
    (void)arg;
    if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_START) {
        if (s_wifi_should_connect) {
            esp_wifi_connect();
        }
    } else if (event_base == WIFI_EVENT && event_id == WIFI_EVENT_STA_DISCONNECTED) {
        s_wifi_connected = false;
        s_ws_connected = false;
        homer_ui_set_connection_status(false, false);
        if (s_wifi_should_connect) {
            vTaskDelay(pdMS_TO_TICKS(2000));
            esp_wifi_connect();
        }
    } else if (event_base == IP_EVENT && event_id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *event = (ip_event_got_ip_t *)event_data;
        char ip_str[20];
        snprintf(ip_str, sizeof(ip_str), IPSTR, IP2STR(&event->ip_info.ip));
        ESP_LOGI(TAG, "Got IP: %s", ip_str);
        s_wifi_connected = true;
        homer_ui_set_connection_status(true, s_ws_connected);
        homer_serial_emit_status("wifi_connected", "Wi-Fi connected", ip_str);
        start_websocket_client();
    }
}

void homer_net_init(homer_net_pcm_rx_cb_t on_tts_pcm, homer_net_chime_cb_t on_chime)
{
    s_on_tts_pcm = on_tts_pcm;
    s_on_chime = on_chime;

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, &wifi_event_handler, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, &wifi_event_handler, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_start());
}

void homer_net_apply_config(const homer_config_t *cfg)
{
    if (!cfg || !cfg->configured) {
        s_wifi_should_connect = false;
        homer_ui_set_state(HOMER_UI_DISCONNECTED, "Provision via USB", "Open Homer Web UI", 0);
        return;
    }

    wifi_config_t wifi_cfg = {0};
    strncpy((char *)wifi_cfg.sta.ssid, cfg->wifi_ssid, sizeof(wifi_cfg.sta.ssid) - 1);
    strncpy((char *)wifi_cfg.sta.password, cfg->wifi_pass, sizeof(wifi_cfg.sta.password) - 1);
    wifi_cfg.sta.threshold.authmode = strlen(cfg->wifi_pass) > 0 ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;

    s_wifi_should_connect = true;
    esp_wifi_disconnect();
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &wifi_cfg));
    esp_wifi_connect();
    homer_ui_set_state(HOMER_UI_IDLE, "Connecting Wi-Fi", cfg->wifi_ssid, 0);
}

bool homer_net_is_bridge_connected(void)
{
    return s_ws_connected;
}

bool homer_net_send_wake(const char *turn_id, const char *trigger)
{
    if (!s_ws_connected) return false;
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "wake");
    cJSON_AddStringToObject(root, "turnId", turn_id);
    cJSON_AddNumberToObject(root, "sampleRate", 16000);
    cJSON_AddStringToObject(root, "trigger", trigger);
    send_json(root);
    cJSON_Delete(root);
    return true;
}

bool homer_net_send_audio(const int16_t *pcm, size_t samples)
{
    if (!s_ws || !s_ws_connected || samples == 0) return false;
    int sent = esp_websocket_client_send_bin(
        s_ws,
        (const char *)pcm,
        (int)(samples * sizeof(int16_t)),
        pdMS_TO_TICKS(100)
    );
    return sent >= 0;
}

bool homer_net_send_eos(const char *turn_id, const char *reason)
{
    if (!s_ws_connected) return false;
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "eos");
    cJSON_AddStringToObject(root, "turnId", turn_id);
    cJSON_AddStringToObject(root, "reason", reason);
    send_json(root);
    cJSON_Delete(root);
    return true;
}

void homer_net_send_mute_state(bool muted)
{
    if (!s_ws_connected) return;
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "mute_state");
    cJSON_AddBoolToObject(root, "muted", muted);
    send_json(root);
    cJSON_Delete(root);
}
