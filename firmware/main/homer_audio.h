#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void homer_audio_init(void);
void homer_audio_trigger_manual_turn(void);
void homer_audio_set_muted(bool muted);
void homer_audio_play_chime(const char *chime_name);
void homer_audio_play_pcm(const uint8_t *pcm, size_t len);

#ifdef __cplusplus
}
#endif
