#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define HOMER_MAX_TILES 4

typedef enum {
    HOMER_UI_IDLE = 0,
    HOMER_UI_LISTENING,
    HOMER_UI_PROCESSING,
    HOMER_UI_SUCCESS,
    HOMER_UI_ERROR,
    HOMER_UI_MUTED,
    HOMER_UI_DISCONNECTED
} homer_ui_state_t;

typedef struct {
    char label[28];
    char entity_id[64];
    char state[16];
    bool active;
    bool present;
} homer_ui_tile_t;

typedef struct {
    char time_str[12];
    char date_str[24];
    char temp_str[16];
    char wake_word[40];
    int lights_on;
    bool has_display_sleep;
    bool screen_off_enabled;
    int dim_after_sec;
    int off_after_sec;
    homer_ui_tile_t tiles[HOMER_MAX_TILES];
} homer_ui_dashboard_t;

typedef void (*homer_ui_touch_talk_cb_t)(void);
typedef void (*homer_ui_tile_tap_cb_t)(int tile_index, const char *entity_id);

void homer_ui_init(homer_ui_touch_talk_cb_t on_talk, homer_ui_tile_tap_cb_t on_tile_tap);
void homer_ui_set_state(homer_ui_state_t state, const char *title, const char *subtitle, int latency_ms);
void homer_ui_set_connection_status(bool wifi_ok, bool bridge_ok);
void homer_ui_update_dashboard(const homer_ui_dashboard_t *dash);
void homer_ui_set_audio_level(uint8_t level_0_to_100);
void homer_ui_wake_display(void);
void homer_ui_set_presence(bool present);
void homer_ui_set_local_temp(float temp_c);

#ifdef __cplusplus
}
#endif
