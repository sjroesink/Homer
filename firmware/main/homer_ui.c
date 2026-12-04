#include "homer_ui.h"

#include <math.h>
#include <stdio.h>
#include <string.h>
#include "bsp/esp-box-3.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "lvgl.h"

static const char *TAG = "homer_ui";

// Brightness & radar-aware 2-stage display sleep
static const int BRIGHTNESS_ACTIVE = 88;
static const int BRIGHTNESS_AMBIENT = 18;
static const int64_t AUTO_IDLE_AFTER_US = 6000000LL; // 6s after success/error so heard text is readable

typedef enum {
    DISP_ACTIVE = 0,
    DISP_DIMMED = 1,
    DISP_OFF = 2
} disp_power_t;

// LVGL widgets - Page 0 (Clock + Animated Homer Eyes + Tap-to-Speak)
static lv_obj_t *s_tileview = NULL;
static lv_obj_t *s_tile_home = NULL;
static lv_obj_t *s_tile_controls = NULL;

static lv_obj_t *s_conn_dot = NULL;
static lv_obj_t *s_clock_label = NULL;
static lv_obj_t *s_date_label = NULL;
static lv_obj_t *s_env_label = NULL;

static lv_obj_t *s_face_box = NULL;
static lv_obj_t *s_eye_left = NULL;
static lv_obj_t *s_eye_right = NULL;
static lv_obj_t *s_pupil_left = NULL;
static lv_obj_t *s_pupil_right = NULL;
static lv_obj_t *s_eq_bars[5] = {NULL};

static lv_obj_t *s_title_label = NULL;
static lv_obj_t *s_subtitle_label = NULL;

// LVGL widgets - Page 1 (2x2 Quick Controls)
static lv_obj_t *s_ctrl_clock_label = NULL;
static lv_obj_t *s_tile_btns[HOMER_MAX_TILES] = {NULL};
static lv_obj_t *s_tile_dots[HOMER_MAX_TILES] = {NULL};
static lv_obj_t *s_tile_state_lbls[HOMER_MAX_TILES] = {NULL};
static lv_obj_t *s_tile_name_lbls[HOMER_MAX_TILES] = {NULL};

static homer_ui_touch_talk_cb_t s_on_talk = NULL;
static homer_ui_tile_tap_cb_t s_on_tile_tap = NULL;

static SemaphoreHandle_t s_ui_mutex = NULL;

// Shared state protected by s_ui_mutex
static bool s_state_dirty = false;
static homer_ui_state_t s_cur_state = HOMER_UI_IDLE;
static homer_ui_state_t s_pending_state = HOMER_UI_IDLE;
static char s_pending_title[96] = "Say \"Hey Jarvis\"";
static char s_pending_subtitle[96] = "Tap to talk  |  Swipe ->";
static int s_pending_latency = 0;

static bool s_conn_dirty = false;
static bool s_pending_wifi = false;
static bool s_pending_bridge = false;

static bool s_dash_dirty = false;
static char s_local_temp_str[16] = "";
static homer_ui_dashboard_t s_dash = {
    .time_str = "--:--",
    .date_str = "Homer",
    .temp_str = "",
    .wake_word = "Hey Jarvis",
    .lights_on = 0,
};

static volatile uint8_t s_audio_level = 0;
static volatile bool s_wake_req = false;
static volatile bool s_radar_present = false;

// Animation & backlight bookkeeping (LVGL thread only)
static int64_t s_last_activity_us = 0;
static int64_t s_state_entered_us = 0;
static disp_power_t s_disp_power = DISP_ACTIVE;
static bool s_screen_off_enabled = true;
static int s_dim_after_sec = 20;
static int s_off_after_sec = 60;
static uint32_t s_anim_tick = 0;
static uint32_t s_next_blink_tick = 70;
static int s_blink_phase = 0; // 0 = idle, 1..4 = blink frames

static void wake_backlight(void)
{
    s_last_activity_us = esp_timer_get_time();
    if (s_disp_power == DISP_OFF) {
        s_disp_power = DISP_ACTIVE;
        bsp_display_backlight_on();
        bsp_display_brightness_set(BRIGHTNESS_ACTIVE);
    } else if (s_disp_power == DISP_DIMMED) {
        s_disp_power = DISP_ACTIVE;
        bsp_display_brightness_set(BRIGHTNESS_ACTIVE);
    }
}

static void on_home_clicked(lv_event_t *e)
{
    (void)e;
    if (s_disp_power == DISP_OFF) {
        // First tap on a black screen wakes the display without triggering a voice turn
        wake_backlight();
        return;
    }
    wake_backlight();
    if (s_cur_state == HOMER_UI_MUTED) {
        return;
    }
    if (s_on_talk) {
        s_on_talk();
    }
}

static void on_quick_tile_clicked(lv_event_t *e)
{
    if (s_disp_power == DISP_OFF) {
        // First tap on a black screen wakes the display without toggling a tile
        wake_backlight();
        return;
    }
    wake_backlight();
    int idx = (int)(intptr_t)lv_event_get_user_data(e);
    if (idx < 0 || idx >= HOMER_MAX_TILES) return;

    char entity_id[64] = "";
    if (s_ui_mutex && xSemaphoreTake(s_ui_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
        if (s_dash.tiles[idx].present && s_dash.tiles[idx].entity_id[0]) {
            strncpy(entity_id, s_dash.tiles[idx].entity_id, sizeof(entity_id) - 1);
            // Optimistic toggle feedback on UI (skip for stateless IR tiles)
            if (strncmp(entity_id, "ir:", 3) != 0) {
                s_dash.tiles[idx].active = !s_dash.tiles[idx].active;
                strncpy(s_dash.tiles[idx].state, s_dash.tiles[idx].active ? "on" : "off", sizeof(s_dash.tiles[idx].state) - 1);
                s_dash_dirty = true;
            }
        }
        xSemaphoreGive(s_ui_mutex);
    }

    if (entity_id[0] && s_on_tile_tap) {
        s_on_tile_tap(idx, entity_id);
    }
}

static void on_tileview_changed(lv_event_t *e)
{
    (void)e;
    wake_backlight();
}

static void apply_eye_geometry(int w, int h, int radius, int offset_x, int offset_y, uint32_t color_hex, bool show_pupils)
{
    lv_color_t col = lv_color_hex(color_hex);

    lv_obj_set_size(s_eye_left, w, h);
    lv_obj_set_size(s_eye_right, w, h);
    lv_obj_set_style_radius(s_eye_left, radius, 0);
    lv_obj_set_style_radius(s_eye_right, radius, 0);
    lv_obj_set_style_bg_color(s_eye_left, col, 0);
    lv_obj_set_style_bg_color(s_eye_right, col, 0);

    lv_obj_align(s_eye_left, LV_ALIGN_CENTER, -46 + offset_x, -6 + offset_y);
    lv_obj_align(s_eye_right, LV_ALIGN_CENTER, 46 + offset_x, -6 + offset_y);

    if (show_pupils && h >= 26) {
        lv_obj_clear_flag(s_pupil_left, LV_OBJ_FLAG_HIDDEN);
        lv_obj_clear_flag(s_pupil_right, LV_OBJ_FLAG_HIDDEN);
        lv_obj_align(s_pupil_left, LV_ALIGN_TOP_RIGHT, -10 + (offset_x / 3), 10);
        lv_obj_align(s_pupil_right, LV_ALIGN_TOP_RIGHT, -10 + (offset_x / 3), 10);
    } else {
        lv_obj_add_flag(s_pupil_left, LV_OBJ_FLAG_HIDDEN);
        lv_obj_add_flag(s_pupil_right, LV_OBJ_FLAG_HIDDEN);
    }
}

static void update_eq_bars(bool visible, uint8_t level)
{
    for (int i = 0; i < 5; i++) {
        if (!s_eq_bars[i]) continue;
        if (!visible) {
            lv_obj_add_flag(s_eq_bars[i], LV_OBJ_FLAG_HIDDEN);
            continue;
        }
        lv_obj_clear_flag(s_eq_bars[i], LV_OBJ_FLAG_HIDDEN);
        float phase = (float)s_anim_tick * 0.45f + (float)i * 1.15f;
        float wave = 0.5f + 0.5f * sinf(phase);
        float amp = 6.0f + ((float)level * 0.24f) * (0.45f + 0.55f * wave);
        int h = (int)amp;
        if (h < 5) h = 5;
        if (h > 26) h = 26;
        lv_obj_set_height(s_eq_bars[i], h);
    }
}

static void apply_dashboard_widgets(const homer_ui_dashboard_t *d, const char *local_temp)
{
    if (s_clock_label && d->time_str[0]) {
        lv_label_set_text(s_clock_label, d->time_str);
    }
    if (s_ctrl_clock_label && d->time_str[0]) {
        lv_label_set_text(s_ctrl_clock_label, d->time_str);
    }
    if (s_date_label && d->date_str[0]) {
        lv_label_set_text(s_date_label, d->date_str);
    }
    if (s_env_label) {
        const char *temp_str = d->temp_str[0] ? d->temp_str : (local_temp ? local_temp : "");
        char env[48];
        if (temp_str[0] && d->lights_on > 0) {
            snprintf(env, sizeof(env), "%s  |  %d aan", temp_str, d->lights_on);
        } else if (temp_str[0]) {
            snprintf(env, sizeof(env), "%s", temp_str);
        } else if (d->lights_on > 0) {
            snprintf(env, sizeof(env), "%d lampen aan", d->lights_on);
        } else {
            snprintf(env, sizeof(env), "Home Ready");
        }
        lv_label_set_text(s_env_label, env);
    }

    for (int i = 0; i < HOMER_MAX_TILES; i++) {
        if (!s_tile_btns[i]) continue;
        const homer_ui_tile_t *t = &d->tiles[i];
        if (t->present && t->label[0]) {
            bool is_ir = (strncmp(t->entity_id, "ir:", 3) == 0);
            lv_label_set_text(s_tile_name_lbls[i], t->label);
            if (is_ir) {
                lv_label_set_text(s_tile_state_lbls[i], "IR");
                lv_obj_set_style_bg_color(s_tile_btns[i], lv_color_hex(0x0E1F36), 0);
                lv_obj_set_style_border_color(s_tile_btns[i], lv_color_hex(0x0EA5E9), 0);
                lv_obj_set_style_bg_color(s_tile_dots[i], lv_color_hex(0x38BDF8), 0);
                lv_obj_set_style_text_color(s_tile_state_lbls[i], lv_color_hex(0x7DD3FC), 0);
            } else {
                lv_label_set_text(s_tile_state_lbls[i], t->active ? "AAN" : "UIT");
                if (t->active) {
                    lv_obj_set_style_bg_color(s_tile_btns[i], lv_color_hex(0x172A45), 0);
                    lv_obj_set_style_border_color(s_tile_btns[i], lv_color_hex(0xF59E0B), 0);
                    lv_obj_set_style_bg_color(s_tile_dots[i], lv_color_hex(0xF59E0B), 0);
                    lv_obj_set_style_text_color(s_tile_state_lbls[i], lv_color_hex(0xFCD34D), 0);
                } else {
                    lv_obj_set_style_bg_color(s_tile_btns[i], lv_color_hex(0x111827), 0);
                    lv_obj_set_style_border_color(s_tile_btns[i], lv_color_hex(0x25324A), 0);
                    lv_obj_set_style_bg_color(s_tile_dots[i], lv_color_hex(0x475569), 0);
                    lv_obj_set_style_text_color(s_tile_state_lbls[i], lv_color_hex(0x64748B), 0);
                }
            }
        } else {
            lv_label_set_text(s_tile_name_lbls[i], i == 0 ? "Stel in via" : (i == 1 ? "Homer Web UI" : "---"));
            lv_label_set_text(s_tile_state_lbls[i], "");
            lv_obj_set_style_bg_color(s_tile_btns[i], lv_color_hex(0x0D1320), 0);
            lv_obj_set_style_border_color(s_tile_btns[i], lv_color_hex(0x1B2436), 0);
            lv_obj_set_style_bg_color(s_tile_dots[i], lv_color_hex(0x1E293B), 0);
        }
    }
}

static void ui_refresh_timer_cb(lv_timer_t *timer)
{
    (void)timer;
    if (!s_ui_mutex || !s_face_box) return;

    s_anim_tick++;
    int64_t now_us = esp_timer_get_time();

    bool do_state = false;
    homer_ui_state_t st = s_cur_state;
    char title[96];
    char subtitle[96];
    int latency = 0;

    bool do_conn = false;
    bool wifi_ok = false;
    bool bridge_ok = false;

    bool do_dash = false;
    homer_ui_dashboard_t dash_copy;
    char local_temp_copy[16] = "";

    if (s_wake_req || s_radar_present) {
        s_wake_req = false;
        wake_backlight();
    }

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
        if (s_dash_dirty) {
            do_dash = true;
            dash_copy = s_dash;
            strncpy(local_temp_copy, s_local_temp_str, sizeof(local_temp_copy) - 1);
            local_temp_copy[sizeof(local_temp_copy) - 1] = '\0';
            s_dash_dirty = false;
        }
        xSemaphoreGive(s_ui_mutex);
    }

    if (do_state) {
        s_cur_state = st;
        s_state_entered_us = now_us;
        if (st != HOMER_UI_IDLE) {
            wake_backlight();
            // Switch back to home face when voice turn starts
            if (st == HOMER_UI_LISTENING && s_tileview && s_tile_home) {
                lv_tileview_set_tile(s_tileview, s_tile_home, LV_ANIM_ON);
            }
        }

        lv_label_set_text(s_title_label, title);
        if (latency > 0) {
            char sub_buf[128];
            snprintf(sub_buf, sizeof(sub_buf), "%d ms  |  %s", latency, subtitle);
            lv_label_set_text(s_subtitle_label, sub_buf);
        } else {
            lv_label_set_text(s_subtitle_label, subtitle);
        }
    }

    // Auto-return to idle face 4.5s after success or error
    if ((s_cur_state == HOMER_UI_SUCCESS || s_cur_state == HOMER_UI_ERROR) &&
        (now_us - s_state_entered_us) >= AUTO_IDLE_AFTER_US) {
        s_cur_state = HOMER_UI_IDLE;
        s_state_entered_us = now_us;
        char wake_prompt[64];
        if (xSemaphoreTake(s_ui_mutex, 0) == pdTRUE) {
            snprintf(wake_prompt, sizeof(wake_prompt), "Say \"%s\"", s_dash.wake_word);
            xSemaphoreGive(s_ui_mutex);
        } else {
            snprintf(wake_prompt, sizeof(wake_prompt), "Say \"Hey Jarvis\"");
        }
        lv_label_set_text(s_title_label, wake_prompt);
        lv_label_set_text(s_subtitle_label, "Tap to talk  |  Swipe ->");
    }

    if (do_conn && s_conn_dot) {
        if (wifi_ok && bridge_ok) {
            lv_obj_set_style_bg_color(s_conn_dot, lv_color_hex(0x22C55E), 0);
        } else if (wifi_ok) {
            lv_obj_set_style_bg_color(s_conn_dot, lv_color_hex(0xF59E0B), 0);
        } else {
            lv_obj_set_style_bg_color(s_conn_dot, lv_color_hex(0xEF4444), 0);
        }
    }

    if (do_dash) {
        if (dash_copy.has_display_sleep) {
            s_screen_off_enabled = dash_copy.screen_off_enabled;
            s_dim_after_sec = dash_copy.dim_after_sec < 0 ? 0 : dash_copy.dim_after_sec;
            s_off_after_sec = dash_copy.off_after_sec < 5 ? 5 : dash_copy.off_after_sec;
            if (!s_screen_off_enabled && s_disp_power == DISP_OFF) {
                wake_backlight();
            }
        }
        apply_dashboard_widgets(&dash_copy, local_temp_copy);
        if (s_cur_state == HOMER_UI_IDLE && dash_copy.wake_word[0]) {
            char prompt[64];
            snprintf(prompt, sizeof(prompt), "Say \"%s\"", dash_copy.wake_word);
            lv_label_set_text(s_title_label, prompt);
        }
    }

    // 2-stage display sleep when idle/muted and no radar presence
    if (!s_radar_present && (s_cur_state == HOMER_UI_IDLE || s_cur_state == HOMER_UI_MUTED)) {
        int64_t idle_us = now_us - s_last_activity_us;
        int64_t dim_us = (int64_t)s_dim_after_sec * 1000000LL;
        int64_t off_us = (int64_t)s_off_after_sec * 1000000LL;

        if (s_screen_off_enabled && s_disp_power != DISP_OFF && idle_us >= off_us) {
            s_disp_power = DISP_OFF;
            bsp_display_brightness_set(0);
            bsp_display_backlight_off();
            ESP_LOGI(TAG, "Display OFF after %d s without motion", s_off_after_sec);
        } else if (s_disp_power == DISP_ACTIVE && s_dim_after_sec > 0 &&
                   (!s_screen_off_enabled || s_dim_after_sec < s_off_after_sec) &&
                   idle_us >= dim_us) {
            s_disp_power = DISP_DIMMED;
            bsp_display_brightness_set(BRIGHTNESS_AMBIENT);
        }
    }

    // Skip eye animation redraws while backlight is completely off
    if (s_disp_power == DISP_OFF) {
        return;
    }

    // Animate Homer Eyes according to current state
    switch (s_cur_state) {
        case HOMER_UI_LISTENING: {
            int pulse = (int)(4.0f * sinf((float)s_anim_tick * 0.35f));
            apply_eye_geometry(56, 64 + pulse, 28, 0, -4, 0x38BDF8, true);
            lv_obj_set_style_border_color(s_face_box, lv_color_hex(0x38BDF8), 0);
            update_eq_bars(true, s_audio_level);
            break;
        }
        case HOMER_UI_PROCESSING: {
            int scan_x = (int)(16.0f * sinf((float)s_anim_tick * 0.25f));
            apply_eye_geometry(52, 40, 18, scan_x, 0, 0xF59E0B, true);
            lv_obj_set_style_border_color(s_face_box, lv_color_hex(0xF59E0B), 0);
            update_eq_bars(false, 0);
            break;
        }
        case HOMER_UI_SUCCESS: {
            int bounce = (int)(3.0f * sinf((float)s_anim_tick * 0.4f));
            apply_eye_geometry(56, 28, 14, 0, -4 + bounce, 0x22C55E, false);
            lv_obj_set_style_border_color(s_face_box, lv_color_hex(0x22C55E), 0);
            update_eq_bars(false, 0);
            break;
        }
        case HOMER_UI_ERROR:
        case HOMER_UI_DISCONNECTED: {
            apply_eye_geometry(48, 36, 12, 0, 0, 0xEF4444, false);
            lv_obj_set_style_border_color(s_face_box, lv_color_hex(0xEF4444), 0);
            update_eq_bars(false, 0);
            break;
        }
        case HOMER_UI_MUTED: {
            apply_eye_geometry(52, 8, 4, 0, 6, 0x64748B, false);
            lv_obj_set_style_border_color(s_face_box, lv_color_hex(0x334155), 0);
            update_eq_bars(false, 0);
            break;
        }
        case HOMER_UI_IDLE:
        default: {
            int eye_h = 56;
            if (s_blink_phase > 0) {
                if (s_blink_phase == 1 || s_blink_phase == 3) eye_h = 22;
                else if (s_blink_phase == 2) eye_h = 6;
                s_blink_phase++;
                if (s_blink_phase > 4) s_blink_phase = 0;
            } else if (s_anim_tick >= s_next_blink_tick) {
                s_blink_phase = 1;
                s_next_blink_tick = s_anim_tick + 75 + (s_anim_tick % 55);
            }

            // Gentle periodic glance
            int glance_x = 0;
            uint32_t cycle = s_anim_tick % 180;
            if (cycle >= 40 && cycle < 65) glance_x = -8;
            else if (cycle >= 110 && cycle < 135) glance_x = 8;

            bool dimmed = (s_disp_power == DISP_DIMMED);
            uint32_t eye_col = dimmed ? 0x1D4ED8 : 0x38BDF8;
            apply_eye_geometry(50, eye_h, 24, glance_x, 0, eye_col, !dimmed);
            lv_obj_set_style_border_color(s_face_box, lv_color_hex(0x162238), 0);
            update_eq_bars(false, 0);
            break;
        }
    }
}

void homer_ui_init(homer_ui_touch_talk_cb_t on_talk, homer_ui_tile_tap_cb_t on_tile_tap)
{
    s_on_talk = on_talk;
    s_on_tile_tap = on_tile_tap;
    s_ui_mutex = xSemaphoreCreateMutex();
    s_last_activity_us = esp_timer_get_time();
    s_state_entered_us = s_last_activity_us;

    bsp_display_cfg_t disp_cfg = {
        .lvgl_port_cfg = ESP_LVGL_PORT_INIT_CONFIG(),
        .buffer_size = BSP_LCD_H_RES * 40, // 25.6 KB internal DMA buffer (frees ~125 KB SRAM vs full-screen)
        .double_buffer = false,
        .flags = {
            .buff_dma = true,
            .buff_spiram = false,
        },
    };
    lv_display_t *disp = bsp_display_start_with_config(&disp_cfg);
    if (!disp) {
        ESP_LOGE(TAG, "Failed to start BOX-3 display");
        return;
    }
    bsp_display_backlight_on();
    bsp_display_brightness_set(BRIGHTNESS_ACTIVE);

    bsp_display_lock(0);

    lv_obj_t *scr = lv_screen_active();
    lv_obj_set_style_bg_color(scr, lv_color_hex(0x070B14), 0);
    lv_obj_set_style_bg_opa(scr, LV_OPA_COVER, 0);

    // Swipeable 2-page Tileview
    s_tileview = lv_tileview_create(scr);
    lv_obj_set_size(s_tileview, 320, 240);
    lv_obj_set_style_bg_color(s_tileview, lv_color_hex(0x070B14), 0);
    lv_obj_set_style_bg_opa(s_tileview, LV_OPA_COVER, 0);
    lv_obj_set_scrollbar_mode(s_tileview, LV_SCROLLBAR_MODE_OFF);
    lv_obj_add_event_cb(s_tileview, on_tileview_changed, LV_EVENT_VALUE_CHANGED, NULL);

    // ==================== PAGE 0: Ambient Clock + Animated Homer Eyes ====================
    s_tile_home = lv_tileview_add_tile(s_tileview, 0, 0, LV_DIR_RIGHT);
    lv_obj_set_style_bg_color(s_tile_home, lv_color_hex(0x070B14), 0);
    lv_obj_set_style_bg_opa(s_tile_home, LV_OPA_COVER, 0);
    lv_obj_add_flag(s_tile_home, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_add_event_cb(s_tile_home, on_home_clicked, LV_EVENT_SHORT_CLICKED, NULL);

    // Top-left: connection dot + digital clock + date
    s_conn_dot = lv_obj_create(s_tile_home);
    lv_obj_set_size(s_conn_dot, 8, 8);
    lv_obj_set_style_radius(s_conn_dot, 4, 0);
    lv_obj_set_style_bg_color(s_conn_dot, lv_color_hex(0xF59E0B), 0);
    lv_obj_set_style_border_width(s_conn_dot, 0, 0);
    lv_obj_align(s_conn_dot, LV_ALIGN_TOP_LEFT, 12, 16);

    s_clock_label = lv_label_create(s_tile_home);
    lv_label_set_text(s_clock_label, "--:--");
    lv_obj_set_style_text_color(s_clock_label, lv_color_hex(0xF8FAFC), 0);
#if LV_FONT_MONTSERRAT_28
    lv_obj_set_style_text_font(s_clock_label, &lv_font_montserrat_28, 0);
#endif
    lv_obj_align(s_clock_label, LV_ALIGN_TOP_LEFT, 26, 6);

    s_date_label = lv_label_create(s_tile_home);
    lv_label_set_text(s_date_label, "Homer");
    lv_obj_set_style_text_color(s_date_label, lv_color_hex(0x64748B), 0);
    lv_obj_align(s_date_label, LV_ALIGN_TOP_LEFT, 26, 36);

    // Top-right: Temperature & Lights summary
    s_env_label = lv_label_create(s_tile_home);
    lv_label_set_text(s_env_label, "Connecting...");
    lv_obj_set_style_text_color(s_env_label, lv_color_hex(0x7DD3FC), 0);
    lv_obj_align(s_env_label, LV_ALIGN_TOP_RIGHT, -12, 14);

    // Centerpiece: Animated Homer Eyes container (tap anywhere to speak)
    s_face_box = lv_obj_create(s_tile_home);
    lv_obj_set_size(s_face_box, 264, 114);
    lv_obj_align(s_face_box, LV_ALIGN_CENTER, 0, -4);
    lv_obj_set_style_bg_color(s_face_box, lv_color_hex(0x0D1424), 0);
    lv_obj_set_style_border_color(s_face_box, lv_color_hex(0x162238), 0);
    lv_obj_set_style_border_width(s_face_box, 2, 0);
    lv_obj_set_style_radius(s_face_box, 24, 0);
    lv_obj_set_style_pad_all(s_face_box, 0, 0);
    lv_obj_clear_flag(s_face_box, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_add_event_cb(s_face_box, on_home_clicked, LV_EVENT_SHORT_CLICKED, NULL);

    // Left & right eyes
    s_eye_left = lv_obj_create(s_face_box);
    lv_obj_set_style_border_width(s_eye_left, 0, 0);
    lv_obj_set_style_pad_all(s_eye_left, 0, 0);
    lv_obj_clear_flag(s_eye_left, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(s_eye_left, LV_OBJ_FLAG_CLICKABLE);

    s_pupil_left = lv_obj_create(s_eye_left);
    lv_obj_set_size(s_pupil_left, 12, 12);
    lv_obj_set_style_radius(s_pupil_left, 6, 0);
    lv_obj_set_style_bg_color(s_pupil_left, lv_color_hex(0xE0F2FE), 0);
    lv_obj_set_style_border_width(s_pupil_left, 0, 0);
    lv_obj_clear_flag(s_pupil_left, LV_OBJ_FLAG_CLICKABLE);

    s_eye_right = lv_obj_create(s_face_box);
    lv_obj_set_style_border_width(s_eye_right, 0, 0);
    lv_obj_set_style_pad_all(s_eye_right, 0, 0);
    lv_obj_clear_flag(s_eye_right, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_clear_flag(s_eye_right, LV_OBJ_FLAG_CLICKABLE);

    s_pupil_right = lv_obj_create(s_eye_right);
    lv_obj_set_size(s_pupil_right, 12, 12);
    lv_obj_set_style_radius(s_pupil_right, 6, 0);
    lv_obj_set_style_bg_color(s_pupil_right, lv_color_hex(0xE0F2FE), 0);
    lv_obj_set_style_border_width(s_pupil_right, 0, 0);
    lv_obj_clear_flag(s_pupil_right, LV_OBJ_FLAG_CLICKABLE);

    // 5 subtle audio equalizer bars underneath eyes (shown while listening)
    for (int i = 0; i < 5; i++) {
        s_eq_bars[i] = lv_obj_create(s_face_box);
        lv_obj_set_size(s_eq_bars[i], 8, 8);
        lv_obj_set_style_radius(s_eq_bars[i], 4, 0);
        lv_obj_set_style_bg_color(s_eq_bars[i], lv_color_hex(0x7DD3FC), 0);
        lv_obj_set_style_border_width(s_eq_bars[i], 0, 0);
        lv_obj_align(s_eq_bars[i], LV_ALIGN_BOTTOM_MID, (i - 2) * 18, -6);
        lv_obj_add_flag(s_eq_bars[i], LV_OBJ_FLAG_HIDDEN);
        lv_obj_clear_flag(s_eq_bars[i], LV_OBJ_FLAG_CLICKABLE);
    }

    apply_eye_geometry(50, 56, 24, 0, 0, 0x38BDF8, true);

    // Bottom status captions
    s_title_label = lv_label_create(s_tile_home);
    lv_label_set_text(s_title_label, "Say \"Hey Jarvis\"");
    lv_obj_set_style_text_color(s_title_label, lv_color_hex(0xF8FAFC), 0);
#if LV_FONT_MONTSERRAT_20
    lv_obj_set_style_text_font(s_title_label, &lv_font_montserrat_20, 0);
#endif
    lv_obj_set_width(s_title_label, 296);
    lv_obj_set_style_text_align(s_title_label, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(s_title_label, LV_LABEL_LONG_DOT);
    lv_obj_align(s_title_label, LV_ALIGN_BOTTOM_MID, 0, -34);

    s_subtitle_label = lv_label_create(s_tile_home);
    lv_label_set_text(s_subtitle_label, "Tap to talk  |  Swipe ->");
    lv_obj_set_style_text_color(s_subtitle_label, lv_color_hex(0x94A3B8), 0);
    lv_obj_set_width(s_subtitle_label, 296);
    lv_obj_set_style_text_align(s_subtitle_label, LV_TEXT_ALIGN_CENTER, 0);
    lv_label_set_long_mode(s_subtitle_label, LV_LABEL_LONG_DOT);
    lv_obj_align(s_subtitle_label, LV_ALIGN_BOTTOM_MID, 0, -14);

    // Page indicator dots (Page 0)
    lv_obj_t *dot0a = lv_obj_create(s_tile_home);
    lv_obj_set_size(dot0a, 14, 4);
    lv_obj_set_style_radius(dot0a, 2, 0);
    lv_obj_set_style_bg_color(dot0a, lv_color_hex(0x38BDF8), 0);
    lv_obj_set_style_border_width(dot0a, 0, 0);
    lv_obj_align(dot0a, LV_ALIGN_BOTTOM_MID, -8, -4);

    lv_obj_t *dot0b = lv_obj_create(s_tile_home);
    lv_obj_set_size(dot0b, 6, 4);
    lv_obj_set_style_radius(dot0b, 2, 0);
    lv_obj_set_style_bg_color(dot0b, lv_color_hex(0x334155), 0);
    lv_obj_set_style_border_width(dot0b, 0, 0);
    lv_obj_align(dot0b, LV_ALIGN_BOTTOM_MID, 8, -4);

    // ==================== PAGE 1: 4 Quick Home Assistant Controls ====================
    s_tile_controls = lv_tileview_add_tile(s_tileview, 1, 0, LV_DIR_LEFT);
    lv_obj_set_style_bg_color(s_tile_controls, lv_color_hex(0x070B14), 0);
    lv_obj_set_style_bg_opa(s_tile_controls, LV_OPA_COVER, 0);

    lv_obj_t *ctrl_hdr = lv_label_create(s_tile_controls);
    lv_label_set_text(ctrl_hdr, "<- Quick Controls");
    lv_obj_set_style_text_color(ctrl_hdr, lv_color_hex(0x38BDF8), 0);
    lv_obj_align(ctrl_hdr, LV_ALIGN_TOP_LEFT, 12, 12);

    s_ctrl_clock_label = lv_label_create(s_tile_controls);
    lv_label_set_text(s_ctrl_clock_label, "--:--");
    lv_obj_set_style_text_color(s_ctrl_clock_label, lv_color_hex(0x94A3B8), 0);
    lv_obj_align(s_ctrl_clock_label, LV_ALIGN_TOP_RIGHT, -12, 12);

    const int coords[4][2] = {
        {12, 40},
        {166, 40},
        {12, 134},
        {166, 134},
    };

    for (int i = 0; i < HOMER_MAX_TILES; i++) {
        lv_obj_t *btn = lv_obj_create(s_tile_controls);
        lv_obj_set_size(btn, 142, 84);
        lv_obj_set_pos(btn, coords[i][0], coords[i][1]);
        lv_obj_set_style_bg_color(btn, lv_color_hex(0x111827), 0);
        lv_obj_set_style_border_color(btn, lv_color_hex(0x25324A), 0);
        lv_obj_set_style_border_width(btn, 2, 0);
        lv_obj_set_style_radius(btn, 16, 0);
        lv_obj_set_style_pad_all(btn, 10, 0);
        lv_obj_clear_flag(btn, LV_OBJ_FLAG_SCROLLABLE);
        lv_obj_add_flag(btn, LV_OBJ_FLAG_CLICKABLE);
        lv_obj_add_event_cb(btn, on_quick_tile_clicked, LV_EVENT_SHORT_CLICKED, (void *)(intptr_t)i);

        lv_obj_t *dot = lv_obj_create(btn);
        lv_obj_set_size(dot, 10, 10);
        lv_obj_set_style_radius(dot, 5, 0);
        lv_obj_set_style_bg_color(dot, lv_color_hex(0x475569), 0);
        lv_obj_set_style_border_width(dot, 0, 0);
        lv_obj_align(dot, LV_ALIGN_TOP_LEFT, 0, 2);
        lv_obj_clear_flag(dot, LV_OBJ_FLAG_CLICKABLE);

        lv_obj_t *st_lbl = lv_label_create(btn);
        lv_label_set_text(st_lbl, "");
        lv_obj_set_style_text_color(st_lbl, lv_color_hex(0x64748B), 0);
        lv_obj_align(st_lbl, LV_ALIGN_TOP_RIGHT, 0, 0);

        lv_obj_t *name_lbl = lv_label_create(btn);
        lv_label_set_text(name_lbl, i == 0 ? "Stel in via" : (i == 1 ? "Homer Web UI" : "---"));
        lv_obj_set_style_text_color(name_lbl, lv_color_hex(0xF8FAFC), 0);
        lv_obj_set_width(name_lbl, 118);
        lv_label_set_long_mode(name_lbl, LV_LABEL_LONG_DOT);
        lv_obj_align(name_lbl, LV_ALIGN_BOTTOM_LEFT, 0, 0);

        s_tile_btns[i] = btn;
        s_tile_dots[i] = dot;
        s_tile_state_lbls[i] = st_lbl;
        s_tile_name_lbls[i] = name_lbl;
    }

    // Page indicator dots (Page 1)
    lv_obj_t *dot1a = lv_obj_create(s_tile_controls);
    lv_obj_set_size(dot1a, 6, 4);
    lv_obj_set_style_radius(dot1a, 2, 0);
    lv_obj_set_style_bg_color(dot1a, lv_color_hex(0x334155), 0);
    lv_obj_set_style_border_width(dot1a, 0, 0);
    lv_obj_align(dot1a, LV_ALIGN_BOTTOM_MID, -8, -4);

    lv_obj_t *dot1b = lv_obj_create(s_tile_controls);
    lv_obj_set_size(dot1b, 14, 4);
    lv_obj_set_style_radius(dot1b, 2, 0);
    lv_obj_set_style_bg_color(dot1b, lv_color_hex(0x38BDF8), 0);
    lv_obj_set_style_border_width(dot1b, 0, 0);
    lv_obj_align(dot1b, LV_ALIGN_BOTTOM_MID, 8, -4);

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

void homer_ui_update_dashboard(const homer_ui_dashboard_t *dash)
{
    if (!s_ui_mutex || !dash) return;
    if (xSemaphoreTake(s_ui_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        s_dash = *dash;
        s_dash_dirty = true;
        xSemaphoreGive(s_ui_mutex);
    }
}

void homer_ui_set_audio_level(uint8_t level_0_to_100)
{
    if (level_0_to_100 > 100) level_0_to_100 = 100;
    s_audio_level = level_0_to_100;
}

void homer_ui_wake_display(void)
{
    s_wake_req = true;
}

void homer_ui_set_presence(bool present)
{
    s_radar_present = present;
    if (present) {
        s_wake_req = true;
    }
}

void homer_ui_set_local_temp(float temp_c)
{
    if (!s_ui_mutex) return;
    if (xSemaphoreTake(s_ui_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
        snprintf(s_local_temp_str, sizeof(s_local_temp_str), "%.1f C", temp_c);
        s_dash_dirty = true;
        xSemaphoreGive(s_ui_mutex);
    }
}
