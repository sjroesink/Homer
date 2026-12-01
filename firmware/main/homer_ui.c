#include "homer_ui.h"

#include <stdio.h>
#include <string.h>
#include "bsp/esp-box-3.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "lvgl.h"

static const char *TAG = "homer_ui";

static lv_obj_t *s_status_badge = NULL;
static lv_obj_t *s_title_label = NULL;
static lv_obj_t *s_subtitle_label = NULL;
static lv_obj_t *s_latency_label = NULL;
static lv_obj_t *s_conn_label = NULL;
static lv_obj_t *s_mute_btn_label = NULL;
static lv_obj_t *s_card = NULL;

static bool s_muted = false;
static homer_ui_touch_talk_cb_t s_on_talk = NULL;
static homer_ui_mute_toggle_cb_t s_on_mute = NULL;

static SemaphoreHandle_t s_ui_mutex = NULL;
static bool s_state_dirty = false;
static homer_ui_state_t s_pending_state = HOMER_UI_IDLE;
static char s_pending_title[96] = "Say \"Hey Jarvis\"";
static char s_pending_subtitle[96] = "Waiting for command";
static int s_pending_latency = 0;

static bool s_conn_dirty = false;
static bool s_pending_wifi = false;
static bool s_pending_bridge = false;

static void on_talk_btn_clicked(lv_event_t *e)
{
    (void)e;
    if (!s_muted && s_on_talk) {
        s_on_talk();
    }
}

static void on_mute_btn_clicked(lv_event_t *e)
{
    (void)e;
    s_muted = !s_muted;
    if (s_mute_btn_label) {
        lv_label_set_text(s_mute_btn_label, s_muted ? "Unmute" : "Mute");
    }
    if (s_on_mute) {
        s_on_mute(s_muted);
    }
}

static void ui_refresh_timer_cb(lv_timer_t *timer)
{
    (void)timer;
    if (!s_ui_mutex || !s_card) return;

    bool do_state = false;
    homer_ui_state_t st = HOMER_UI_IDLE;
    char title[96];
    char subtitle[96];
    int latency = 0;

    bool do_conn = false;
    bool wifi_ok = false;
    bool bridge_ok = false;

    if (xSemaphoreTake(s_ui_mutex, 0) == pdTRUE) {
        if (s_state_dirty) {
            do_state = true;
            st = s_pending_state;
            strncpy(title, s_pending_title, sizeof(title) - 1);
            title[sizeof(title) - 1] = '\0';
            strncpy(subtitle, s_pending_subtitle, sizeof(subtitle) - 1);
            subtitle[sizeof(subtitle) - 1] = '\0';
            latency = s_pending_latency;
            s_state_dirty = false;
        }
        if (s_conn_dirty) {
            do_conn = true;
            wifi_ok = s_pending_wifi;
            bridge_ok = s_pending_bridge;
            s_conn_dirty = false;
        }
        xSemaphoreGive(s_ui_mutex);
    }

    if (do_state) {
        uint32_t border_hex = 0x263248;
        const char *badge = "READY";
        switch (st) {
            case HOMER_UI_LISTENING:
                border_hex = 0x38BDF8;
                badge = "LISTENING";
                break;
            case HOMER_UI_PROCESSING:
                border_hex = 0xF59E0B;
                badge = "THINKING";
                break;
            case HOMER_UI_SUCCESS:
                border_hex = 0x22C55E;
                badge = "DONE";
                break;
            case HOMER_UI_ERROR:
                border_hex = 0xEF4444;
                badge = "ERROR";
                break;
            case HOMER_UI_MUTED:
                border_hex = 0x64748B;
                badge = "MUTED";
                break;
            case HOMER_UI_DISCONNECTED:
                border_hex = 0xEF4444;
                badge = "OFFLINE";
                break;
            default:
                break;
        }

        lv_obj_set_style_border_color(s_card, lv_color_hex(border_hex), 0);
        lv_label_set_text(s_status_badge, badge);
        lv_obj_set_style_text_color(s_status_badge, lv_color_hex(border_hex), 0);
        lv_label_set_text(s_title_label, title);
        lv_label_set_text(s_subtitle_label, subtitle);

        if (latency > 0) {
            char buf[24];
            snprintf(buf, sizeof(buf), "%d ms", latency);
            lv_label_set_text(s_latency_label, buf);
        } else {
            lv_label_set_text(s_latency_label, "");
        }
    }

    if (do_conn && s_conn_label) {
        if (wifi_ok && bridge_ok) {
            lv_label_set_text(s_conn_label, "Online");
            lv_obj_set_style_text_color(s_conn_label, lv_color_hex(0x22C55E), 0);
        } else if (wifi_ok) {
            lv_label_set_text(s_conn_label, "Wi-Fi OK");
            lv_obj_set_style_text_color(s_conn_label, lv_color_hex(0xF59E0B), 0);
        } else {
            lv_label_set_text(s_conn_label, "No Wi-Fi");
            lv_obj_set_style_text_color(s_conn_label, lv_color_hex(0xEF4444), 0);
        }
    }
}

void homer_ui_init(homer_ui_touch_talk_cb_t on_talk, homer_ui_mute_toggle_cb_t on_mute)
{
    s_on_talk = on_talk;
    s_on_mute = on_mute;
    s_ui_mutex = xSemaphoreCreateMutex();

    lv_display_t *disp = bsp_display_start();
    if (!disp) {
        ESP_LOGE(TAG, "Failed to start BOX-3 display");
        return;
    }
    bsp_display_backlight_on();
    bsp_display_brightness_set(80);

    bsp_display_lock(0);

    lv_obj_t *scr = lv_screen_active();
    lv_obj_set_style_bg_color(scr, lv_color_hex(0x0B0F17), 0);
    lv_obj_set_style_bg_opa(scr, LV_OPA_COVER, 0);

    lv_obj_t *header = lv_label_create(scr);
    lv_label_set_text(header, "HOMER");
    lv_obj_set_style_text_color(header, lv_color_hex(0x38BDF8), 0);
    lv_obj_align(header, LV_ALIGN_TOP_LEFT, 12, 10);

    s_conn_label = lv_label_create(scr);
    lv_label_set_text(s_conn_label, "Setup USB");
    lv_obj_set_style_text_color(s_conn_label, lv_color_hex(0x94A3B8), 0);
    lv_obj_align(s_conn_label, LV_ALIGN_TOP_RIGHT, -12, 10);

    s_card = lv_obj_create(scr);
    lv_obj_set_size(s_card, 296, 132);
    lv_obj_align(s_card, LV_ALIGN_CENTER, 0, -6);
    lv_obj_set_style_bg_color(s_card, lv_color_hex(0x131B2E), 0);
    lv_obj_set_style_border_color(s_card, lv_color_hex(0x263248), 0);
    lv_obj_set_style_border_width(s_card, 2, 0);
    lv_obj_set_style_radius(s_card, 14, 0);

    s_status_badge = lv_label_create(s_card);
    lv_label_set_text(s_status_badge, "READY");
    lv_obj_set_style_text_color(s_status_badge, lv_color_hex(0x38BDF8), 0);
    lv_obj_align(s_status_badge, LV_ALIGN_TOP_LEFT, 2, 0);

    s_latency_label = lv_label_create(s_card);
    lv_label_set_text(s_latency_label, "");
    lv_obj_set_style_text_color(s_latency_label, lv_color_hex(0x86EFAC), 0);
    lv_obj_align(s_latency_label, LV_ALIGN_TOP_RIGHT, -2, 0);

    s_title_label = lv_label_create(s_card);
    lv_label_set_text(s_title_label, "Say \"Hey Jarvis\"");
    lv_obj_set_style_text_color(s_title_label, lv_color_hex(0xF8FAFC), 0);
    lv_obj_set_width(s_title_label, 268);
    lv_label_set_long_mode(s_title_label, LV_LABEL_LONG_DOT);
    lv_obj_align(s_title_label, LV_ALIGN_LEFT_MID, 2, 2);

    s_subtitle_label = lv_label_create(s_card);
    lv_label_set_text(s_subtitle_label, "Waiting for command");
    lv_obj_set_style_text_color(s_subtitle_label, lv_color_hex(0x94A3B8), 0);
    lv_obj_set_width(s_subtitle_label, 268);
    lv_label_set_long_mode(s_subtitle_label, LV_LABEL_LONG_DOT);
    lv_obj_align(s_subtitle_label, LV_ALIGN_BOTTOM_LEFT, 2, -2);

    lv_obj_t *talk_btn = lv_button_create(scr);
    lv_obj_set_size(talk_btn, 144, 42);
    lv_obj_align(talk_btn, LV_ALIGN_BOTTOM_LEFT, 12, -10);
    lv_obj_set_style_bg_color(talk_btn, lv_color_hex(0x0EA5E9), 0);
    lv_obj_add_event_cb(talk_btn, on_talk_btn_clicked, LV_EVENT_CLICKED, NULL);
    lv_obj_t *talk_lbl = lv_label_create(talk_btn);
    lv_label_set_text(talk_lbl, "Speak");
    lv_obj_center(talk_lbl);

    lv_obj_t *mute_btn = lv_button_create(scr);
    lv_obj_set_size(mute_btn, 140, 42);
    lv_obj_align(mute_btn, LV_ALIGN_BOTTOM_RIGHT, -12, -10);
    lv_obj_set_style_bg_color(mute_btn, lv_color_hex(0x1E293B), 0);
    lv_obj_add_event_cb(mute_btn, on_mute_btn_clicked, LV_EVENT_CLICKED, NULL);
    s_mute_btn_label = lv_label_create(mute_btn);
    lv_label_set_text(s_mute_btn_label, "Mute");
    lv_obj_center(s_mute_btn_label);

    lv_timer_create(ui_refresh_timer_cb, 50, NULL);

    bsp_display_unlock();
}

void homer_ui_set_state(homer_ui_state_t state, const char *title, const char *subtitle, int latency_ms)
{
    if (!s_ui_mutex) return;
    if (xSemaphoreTake(s_ui_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_pending_state = state;
        if (title) {
            strncpy(s_pending_title, title, sizeof(s_pending_title) - 1);
            s_pending_title[sizeof(s_pending_title) - 1] = '\0';
        }
        if (subtitle) {
            strncpy(s_pending_subtitle, subtitle, sizeof(s_pending_subtitle) - 1);
            s_pending_subtitle[sizeof(s_pending_subtitle) - 1] = '\0';
        }
        s_pending_latency = latency_ms;
        s_state_dirty = true;
        xSemaphoreGive(s_ui_mutex);
    }
}

void homer_ui_set_connection_status(bool wifi_ok, bool bridge_ok)
{
    if (!s_ui_mutex) return;
    if (xSemaphoreTake(s_ui_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_pending_wifi = wifi_ok;
        s_pending_bridge = bridge_ok;
        s_conn_dirty = true;
        xSemaphoreGive(s_ui_mutex);
    }
}
