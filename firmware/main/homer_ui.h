#pragma once

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    HOMER_UI_IDLE = 0,
    HOMER_UI_LISTENING,
    HOMER_UI_PROCESSING,
    HOMER_UI_SUCCESS,
    HOMER_UI_ERROR,
    HOMER_UI_MUTED,
    HOMER_UI_DISCONNECTED
} homer_ui_state_t;

typedef void (*homer_ui_touch_talk_cb_t)(void);
typedef void (*homer_ui_mute_toggle_cb_t)(bool muted);

void homer_ui_init(homer_ui_touch_talk_cb_t on_talk, homer_ui_mute_toggle_cb_t on_mute);
void homer_ui_set_state(homer_ui_state_t state, const char *title, const char *subtitle, int latency_ms);
void homer_ui_set_connection_status(bool wifi_ok, bool bridge_ok);

#ifdef __cplusplus
}
#endif
