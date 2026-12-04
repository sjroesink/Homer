#include "homer_net.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "cJSON.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_websocket_client.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "homer_dock.h"
#include "homer_ir.h"
#include "homer_mww.h"
#include "homer_ui.h"

static const char *TAG = "homer_net";
#define HOMER_TEXT_BUF_SIZE 8192

typedef enum {
    RX_BIN_TTS = 0,
    RX_BIN_WAKE_WORD = 1,
} rx_bin_mode_t;

static esp_websocket_client_handle_t s_ws = NULL;
static bool s_wifi_should_connect = false;
static bool s_wifi_connected = false;
static bool s_ws_connected = false;
static homer_net_pcm_rx_cb_t s_on_tts_pcm = NULL;
static homer_net_chime_cb_t s_on_chime = NULL;
static char *s_text_buf = NULL;
static size_t s_text_len = 0;
static bool s_cur_frame_is_bin = false;

static rx_bin_mode_t s_rx_bin_mode = RX_BIN_TTS;
static uint8_t *s_ww_buf = NULL;
static size_t s_ww_expected = 0;
static size_t s_ww_received = 0;
static char s_ww_id[64] = "";
static char s_ww_name[64] = "";
static float s_ww_cutoff = 0.90f;
static int s_ww_window = 5;
static size_t s_ww_arena = 32768;

static void reset_ww_rx_buffer(void)
{
    if (s_ww_buf) {
        heap_caps_free(s_ww_buf);
        s_ww_buf = NULL;
    }
    s_ww_expected = 0;
    s_ww_received = 0;
    s_rx_bin_mode = RX_BIN_TTS;
}

static void show_idle_wake_prompt(const char *subtitle)
{
    char prompt[96];
    snprintf(prompt, sizeof(prompt), "Say \"%s\"", homer_mww_get_active_name());
    homer_ui_set_state(HOMER_UI_IDLE, prompt, subtitle ? subtitle : "Ready", 0);
}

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
    cJSON_AddStringToObject(root, "wakeWordId", homer_mww_get_active_id());
    cJSON_AddStringToObject(root, "wakeWordSha256", homer_mww_get_active_sha256());

    homer_dock_caps_t dock_caps;
    homer_dock_get_caps(&dock_caps);
    cJSON_AddStringToObject(root, "dock", homer_dock_get_type_str());
    cJSON *caps = cJSON_AddObjectToObject(root, "capabilities");
    if (caps) {
        cJSON_AddBoolToObject(caps, "irTx", dock_caps.has_ir_tx);
        cJSON_AddBoolToObject(caps, "irRx", dock_caps.has_ir_rx);
        cJSON_AddBoolToObject(caps, "radar", dock_caps.has_radar);
        cJSON_AddBoolToObject(caps, "tempHumidity", dock_caps.has_temp_humidity);
    }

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
    if (!cJSON_IsString(type)) {
        cJSON_Delete(root);
        return;
    }

    if (strcmp(type->valuestring, "ui_state") == 0) {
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

        if (ui_st == HOMER_UI_IDLE && !cJSON_IsString(title)) {
            show_idle_wake_prompt(cJSON_IsString(sub) ? sub->valuestring : "Connected to Homer");
        } else {
            homer_ui_set_state(
                ui_st,
                cJSON_IsString(title) ? title->valuestring : NULL,
                cJSON_IsString(sub) ? sub->valuestring : NULL,
                cJSON_IsNumber(lat) ? (int)lat->valuedouble : 0
            );
        }

        if (cJSON_IsString(chime) && s_on_chime) {
            s_on_chime(chime->valuestring);
        }
    } else if (strcmp(type->valuestring, "dashboard_state") == 0) {
        homer_ui_dashboard_t dash;
        memset(&dash, 0, sizeof(dash));

        cJSON *time_j = cJSON_GetObjectItem(root, "time");
        cJSON *date_j = cJSON_GetObjectItem(root, "date");
        cJSON *temp_j = cJSON_GetObjectItem(root, "tempText");
        cJSON *lights_j = cJSON_GetObjectItem(root, "lightsOn");
        cJSON *ww_j = cJSON_GetObjectItem(root, "wakeWord");
        cJSON *tiles_j = cJSON_GetObjectItem(root, "tiles");
        cJSON *scr_off_j = cJSON_GetObjectItem(root, "screenOffEnabled");
        cJSON *dim_sec_j = cJSON_GetObjectItem(root, "dimAfterSec");
        cJSON *off_sec_j = cJSON_GetObjectItem(root, "offAfterSec");

        if (cJSON_IsString(time_j)) strncpy(dash.time_str, time_j->valuestring, sizeof(dash.time_str) - 1);
        if (cJSON_IsString(date_j)) strncpy(dash.date_str, date_j->valuestring, sizeof(dash.date_str) - 1);
        if (cJSON_IsString(temp_j)) strncpy(dash.temp_str, temp_j->valuestring, sizeof(dash.temp_str) - 1);
        if (cJSON_IsNumber(lights_j)) dash.lights_on = (int)lights_j->valuedouble;
        if (cJSON_IsBool(scr_off_j) || cJSON_IsNumber(dim_sec_j) || cJSON_IsNumber(off_sec_j)) {
            dash.has_display_sleep = true;
            dash.screen_off_enabled = cJSON_IsBool(scr_off_j) ? cJSON_IsTrue(scr_off_j) : true;
            dash.dim_after_sec = cJSON_IsNumber(dim_sec_j) ? (int)dim_sec_j->valuedouble : 20;
            dash.off_after_sec = cJSON_IsNumber(off_sec_j) ? (int)off_sec_j->valuedouble : 60;
        }
        if (cJSON_IsString(ww_j)) {
            strncpy(dash.wake_word, ww_j->valuestring, sizeof(dash.wake_word) - 1);
        } else {
            strncpy(dash.wake_word, homer_mww_get_active_name(), sizeof(dash.wake_word) - 1);
        }

        if (cJSON_IsArray(tiles_j)) {
            int n = cJSON_GetArraySize(tiles_j);
            if (n > HOMER_MAX_TILES) n = HOMER_MAX_TILES;
            for (int i = 0; i < n; i++) {
                cJSON *item = cJSON_GetArrayItem(tiles_j, i);
                if (!cJSON_IsObject(item)) continue;
                cJSON *lbl = cJSON_GetObjectItem(item, "label");
                cJSON *eid = cJSON_GetObjectItem(item, "entityId");
                cJSON *st = cJSON_GetObjectItem(item, "state");
                cJSON *act = cJSON_GetObjectItem(item, "active");
                if (cJSON_IsString(lbl)) strncpy(dash.tiles[i].label, lbl->valuestring, sizeof(dash.tiles[i].label) - 1);
                if (cJSON_IsString(eid)) strncpy(dash.tiles[i].entity_id, eid->valuestring, sizeof(dash.tiles[i].entity_id) - 1);
                if (cJSON_IsString(st)) strncpy(dash.tiles[i].state, st->valuestring, sizeof(dash.tiles[i].state) - 1);
                dash.tiles[i].active = cJSON_IsBool(act) && cJSON_IsTrue(act);
                dash.tiles[i].present = dash.tiles[i].entity_id[0] != '\0';
            }
        }
        homer_ui_update_dashboard(&dash);
    } else if (strcmp(type->valuestring, "tts_start") == 0) {
        s_rx_bin_mode = RX_BIN_TTS;
    } else if (strcmp(type->valuestring, "tts_end") == 0) {
        s_rx_bin_mode = RX_BIN_TTS;
    } else if (strcmp(type->valuestring, "wake_word_start") == 0) {
        reset_ww_rx_buffer();
        cJSON *id = cJSON_GetObjectItem(root, "id");
        cJSON *name = cJSON_GetObjectItem(root, "name");
        cJSON *size = cJSON_GetObjectItem(root, "size");
        cJSON *cutoff = cJSON_GetObjectItem(root, "probabilityCutoff");
        cJSON *win = cJSON_GetObjectItem(root, "slidingWindowSize");
        cJSON *arena = cJSON_GetObjectItem(root, "tensorArenaSize");

        size_t expected = cJSON_IsNumber(size) ? (size_t)size->valuedouble : 0;
        if (expected >= 16 && expected <= 512 * 1024) {
            s_ww_buf = (uint8_t *)heap_caps_malloc(expected, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
            if (s_ww_buf) {
                s_ww_expected = expected;
                s_ww_received = 0;
                strncpy(s_ww_id, cJSON_IsString(id) ? id->valuestring : "custom", sizeof(s_ww_id) - 1);
                s_ww_id[sizeof(s_ww_id) - 1] = '\0';
                strncpy(s_ww_name, cJSON_IsString(name) ? name->valuestring : s_ww_id, sizeof(s_ww_name) - 1);
                s_ww_name[sizeof(s_ww_name) - 1] = '\0';
                s_ww_cutoff = cJSON_IsNumber(cutoff) ? (float)cutoff->valuedouble : 0.90f;
                s_ww_window = cJSON_IsNumber(win) ? (int)win->valuedouble : 5;
                s_ww_arena = cJSON_IsNumber(arena) ? (size_t)arena->valuedouble : 32768;
                s_rx_bin_mode = RX_BIN_WAKE_WORD;
                ESP_LOGI(TAG, "Receiving wake word '%s' (%u bytes)...", s_ww_name, (unsigned)expected);
                homer_ui_set_state(HOMER_UI_PROCESSING, "Updating Wake Word", s_ww_name, 0);
            } else {
                ESP_LOGE(TAG, "Failed to allocate %u bytes for wake word transfer", (unsigned)expected);
            }
        }
    } else if (strcmp(type->valuestring, "wake_word_end") == 0) {
        if (s_rx_bin_mode == RX_BIN_WAKE_WORD && s_ww_buf && s_ww_received == s_ww_expected) {
            esp_err_t err = homer_mww_load_model(
                s_ww_id,
                s_ww_name,
                s_ww_buf,
                s_ww_received,
                s_ww_cutoff,
                s_ww_window,
                s_ww_arena
            );
            if (err == ESP_OK) {
                show_idle_wake_prompt("Wake word updated");
            } else {
                homer_ui_set_state(HOMER_UI_ERROR, "Wake Word Error", "Model load failed", 0);
            }
        } else if (s_rx_bin_mode == RX_BIN_WAKE_WORD) {
            ESP_LOGW(
                TAG,
                "Wake word transfer incomplete: %u / %u bytes",
                (unsigned)s_ww_received,
                (unsigned)s_ww_expected
            );
        }
        reset_ww_rx_buffer();
    } else if (strcmp(type->valuestring, "ir_send") == 0) {
        cJSON *carrier_j = cJSON_GetObjectItem(root, "carrierHz");
        cJSON *timings_j = cJSON_GetObjectItem(root, "timingsUs");
        cJSON *repeats_j = cJSON_GetObjectItem(root, "repeats");
        uint32_t carrier_hz = cJSON_IsNumber(carrier_j) ? (uint32_t)carrier_j->valuedouble : 38000;
        int repeats = cJSON_IsNumber(repeats_j) ? (int)repeats_j->valuedouble : 1;
        if (cJSON_IsArray(timings_j)) {
            int n = cJSON_GetArraySize(timings_j);
            if (n >= 2 && n <= 1024) {
                uint16_t *timings = (uint16_t *)heap_caps_malloc(
                    (size_t)n * sizeof(uint16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT
                );
                if (!timings) {
                    timings = (uint16_t *)malloc((size_t)n * sizeof(uint16_t));
                }
                if (timings) {
                    for (int i = 0; i < n; i++) {
                        cJSON *item = cJSON_GetArrayItem(timings_j, i);
                        int val = cJSON_IsNumber(item) ? (int)item->valuedouble : 0;
                        if (val < 1) val = 1;
                        if (val > 65000) val = 65000;
                        timings[i] = (uint16_t)val;
                    }
                    homer_ir_send(carrier_hz, timings, (size_t)n, repeats);
                    free(timings);
                }
            }
        }
    } else if (strcmp(type->valuestring, "ir_learn_start") == 0) {
        cJSON *req_j = cJSON_GetObjectItem(root, "requestId");
        cJSON *to_j = cJSON_GetObjectItem(root, "timeoutMs");
        const char *req_id = cJSON_IsString(req_j) ? req_j->valuestring : "learn";
        int timeout_ms = cJSON_IsNumber(to_j) ? (int)to_j->valuedouble : 10000;
        homer_ui_set_state(HOMER_UI_LISTENING, "IR Leren...", "Richt afstandsbediening", 0);
        homer_ir_learn_async(req_id, timeout_ms);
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
            reset_ww_rx_buffer();
            homer_ui_set_connection_status(s_wifi_connected, true);
            show_idle_wake_prompt("Connected to Homer");
            send_hello();
            homer_serial_emit_status("bridge_connected", "Connected to Homer Bridge", NULL);
            break;

        case WEBSOCKET_EVENT_DISCONNECTED:
            ESP_LOGW(TAG, "Disconnected from Homer Bridge");
            s_ws_connected = false;
            reset_ww_rx_buffer();
            homer_ui_set_connection_status(s_wifi_connected, false);
            break;

        case WEBSOCKET_EVENT_DATA:
            if (data->op_code == 0x02) {
                s_cur_frame_is_bin = true;
            } else if (data->op_code == 0x01) {
                s_cur_frame_is_bin = false;
            }

            if (data->op_code == 0x02 || (data->op_code == 0x00 && s_cur_frame_is_bin)) {
                if (data->data_len > 0) {
                    if (s_rx_bin_mode == RX_BIN_WAKE_WORD) {
                        if (s_ww_buf && s_ww_received + (size_t)data->data_len <= s_ww_expected) {
                            memcpy(s_ww_buf + s_ww_received, data->data_ptr, (size_t)data->data_len);
                            s_ww_received += (size_t)data->data_len;
                        }
                    } else if (s_on_tts_pcm) {
                        s_on_tts_pcm((const uint8_t *)data->data_ptr, (size_t)data->data_len);
                    }
                }
            } else if (data->op_code == 0x01 || (data->op_code == 0x00 && !s_cur_frame_is_bin)) {
                if (data->payload_offset == 0) {
                    s_text_len = 0;
                }
                if (s_text_buf && s_text_len + (size_t)data->data_len < HOMER_TEXT_BUF_SIZE) {
                    memcpy(s_text_buf + s_text_len, data->data_ptr, (size_t)data->data_len);
                    s_text_len += (size_t)data->data_len;
                    s_text_buf[s_text_len] = '\0';
                }
                if (data->payload_offset + data->data_len >= data->payload_len) {
                    if (s_text_buf && s_text_len > 0) {
                        handle_ws_json(s_text_buf);
                    }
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
        .task_stack = 16384,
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
        homer_ui_set_state(HOMER_UI_IDLE, "Connecting Bridge", ip_str, 0);
        homer_serial_emit_status("wifi_connected", "Wi-Fi connected", ip_str);
        start_websocket_client();
    }
}

void homer_net_init(homer_net_pcm_rx_cb_t on_tts_pcm, homer_net_chime_cb_t on_chime)
{
    s_on_tts_pcm = on_tts_pcm;
    s_on_chime = on_chime;

    if (!s_text_buf) {
        s_text_buf = (char *)heap_caps_malloc(HOMER_TEXT_BUF_SIZE, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
        if (!s_text_buf) {
            s_text_buf = (char *)malloc(HOMER_TEXT_BUF_SIZE);
        }
    }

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

void homer_net_send_tile_action(int tile_index, const char *entity_id)
{
    if (!s_ws_connected || !entity_id || !entity_id[0]) return;
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "tile_action");
    cJSON_AddNumberToObject(root, "tileIndex", tile_index);
    cJSON_AddStringToObject(root, "entityId", entity_id);
    send_json(root);
    cJSON_Delete(root);
}

void homer_net_send_sensor_telemetry(bool has_temp, float temp_c, float hum_pct, bool has_pres, bool presence)
{
    if (!s_ws_connected) return;
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "sensor_telemetry");
    if (has_temp) {
        cJSON_AddNumberToObject(root, "temperatureC", roundf(temp_c * 10.0f) / 10.0);
        cJSON_AddNumberToObject(root, "humidityPct", roundf(hum_pct * 10.0f) / 10.0);
    }
    if (has_pres) {
        cJSON_AddBoolToObject(root, "presence", presence);
    }
    send_json(root);
    cJSON_Delete(root);
}

void homer_net_send_ir_learned(
    const char *request_id,
    bool ok,
    uint32_t carrier_hz,
    const uint16_t *timings,
    size_t count,
    const char *reason
)
{
    if (ok) {
        homer_ui_set_state(HOMER_UI_SUCCESS, "IR Geleerd!", "Code opgeslagen", 0);
    } else {
        homer_ui_set_state(HOMER_UI_ERROR, "IR Leren mislukt", reason ? reason : "Timeout", 0);
    }
    if (!s_ws_connected) return;
    cJSON *root = cJSON_CreateObject();
    cJSON_AddStringToObject(root, "type", "ir_learned");
    if (request_id && request_id[0]) {
        cJSON_AddStringToObject(root, "requestId", request_id);
    }
    cJSON_AddBoolToObject(root, "ok", ok);
    cJSON_AddNumberToObject(root, "carrierHz", carrier_hz);
    cJSON *arr = cJSON_AddArrayToObject(root, "timingsUs");
    if (arr && timings && count > 0) {
        for (size_t i = 0; i < count; i++) {
            cJSON_AddItemToArray(arr, cJSON_CreateNumber(timings[i]));
        }
    }
    if (reason && reason[0]) {
        cJSON_AddStringToObject(root, "reason", reason);
    }
    send_json(root);
    cJSON_Delete(root);
}
