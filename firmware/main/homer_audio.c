#include "homer_audio.h"

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "bsp/esp-box-3.h"
#include "driver/gpio.h"
#include "esp_afe_config.h"
#include "esp_afe_sr_iface.h"
#include "esp_afe_sr_models.h"
#include "esp_codec_dev.h"
#include "esp_log.h"
#include "model_path.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "homer_mww.h"
#include "homer_net.h"
#include "homer_ui.h"

static const char *TAG = "homer_audio";

static esp_codec_dev_handle_t s_mic_dev = NULL;
static esp_codec_dev_handle_t s_spk_dev = NULL;
static SemaphoreHandle_t s_spk_mutex = NULL;

static const esp_afe_sr_iface_t *s_afe_handle = NULL;
static esp_afe_sr_data_t *s_afe_data = NULL;

static volatile bool s_muted = false;
static volatile bool s_capturing = false;
static volatile bool s_manual_trigger = false;
static volatile uint32_t s_ch0_avg = 0;
static volatile uint32_t s_ch1_avg = 0;
static char s_turn_id[32];
static uint32_t s_turn_seq = 0;

static void write_mono_to_stereo_spk(const int16_t *mono, size_t samples)
{
    if (!s_spk_dev || !s_spk_mutex || !mono || samples == 0) return;
    int16_t stereo_chunk[512]; // 256 stereo frames
    xSemaphoreTake(s_spk_mutex, portMAX_DELAY);
    size_t offset = 0;
    while (offset < samples) {
        size_t n = samples - offset;
        if (n > 256) n = 256;
        for (size_t i = 0; i < n; i++) {
            int16_t s = mono[offset + i];
            stereo_chunk[i * 2] = s;
            stereo_chunk[i * 2 + 1] = s;
        }
        esp_codec_dev_write(s_spk_dev, stereo_chunk, (int)(n * 2 * sizeof(int16_t)));
        offset += n;
    }
    xSemaphoreGive(s_spk_mutex);
}

static void play_tone(int freq_hz, int duration_ms, float amp)
{
    if (!s_spk_dev || !s_spk_mutex) return;
    int samples = (16000 * duration_ms) / 1000;
    int16_t *buf = (int16_t *)malloc((size_t)samples * sizeof(int16_t));
    if (!buf) return;

    const float two_pi_f = 6.2831853f * (float)freq_hz / 16000.0f;
    for (int i = 0; i < samples; i++) {
        float env = 1.0f;
        if (i < 120) env = (float)i / 120.0f;
        else if (i > samples - 160) env = (float)(samples - i) / 160.0f;
        buf[i] = (int16_t)(sinf(two_pi_f * (float)i) * amp * env * 22000.0f);
    }

    write_mono_to_stereo_spk(buf, (size_t)samples);
    free(buf);
}

void homer_audio_play_chime(const char *chime_name)
{
    if (!chime_name || strcmp(chime_name, "none") == 0) return;
    if (strcmp(chime_name, "listen") == 0) {
        play_tone(660, 70, 0.30f);
        play_tone(880, 90, 0.30f);
    } else if (strcmp(chime_name, "success") == 0) {
        play_tone(784, 70, 0.32f);
        play_tone(1046, 110, 0.32f);
    } else if (strcmp(chime_name, "error") == 0) {
        play_tone(330, 140, 0.35f);
        play_tone(240, 180, 0.35f);
    }
}

void homer_audio_play_pcm(const uint8_t *pcm, size_t len)
{
    if (!s_spk_dev || !s_spk_mutex || !pcm || len < 2) return;
    write_mono_to_stereo_spk((const int16_t *)pcm, len / sizeof(int16_t));
}

void homer_audio_trigger_manual_turn(void)
{
    if (!s_muted) {
        s_manual_trigger = true;
    }
}

void homer_audio_set_muted(bool muted)
{
    s_muted = muted;
    if (muted) {
        s_capturing = false;
        homer_ui_set_audio_level(0);
        homer_ui_set_state(HOMER_UI_MUTED, "Microphone Muted", "Press top Mute button", 0);
    } else {
        homer_mww_reset();
        char prompt[96];
        snprintf(prompt, sizeof(prompt), "Say \"%s\"", homer_mww_get_active_name());
        homer_ui_set_state(HOMER_UI_IDLE, prompt, "Tap to talk  |  Swipe ->", 0);
    }
    homer_net_send_mute_state(muted);
}

static void start_capture_turn(const char *trigger)
{
    if (!homer_net_is_bridge_connected()) {
        homer_ui_set_state(HOMER_UI_DISCONNECTED, "Bridge Offline", "Check Wi-Fi / Homer", 0);
        homer_audio_play_chime("error");
        return;
    }

    snprintf(s_turn_id, sizeof(s_turn_id), "t%lu", (unsigned long)(++s_turn_seq));
    homer_ui_set_state(HOMER_UI_LISTENING, "Listening...", "Speak your command", 0);
    // Play listen chime BEFORE opening capture so the chime never leaks into Whisper STT!
    homer_audio_play_chime("listen");
    vTaskDelay(pdMS_TO_TICKS(80));
    if (s_afe_handle && s_afe_data) {
        s_afe_handle->reset_buffer(s_afe_data);
    }
    s_capturing = true;
    homer_net_send_wake(s_turn_id, trigger);
}

static void mic_feed_task(void *arg)
{
    (void)arg;
    int chunksize = s_afe_handle->get_feed_chunksize(s_afe_data);
    int nch = s_afe_handle->get_feed_channel_num(s_afe_data);
    size_t bytes = (size_t)(chunksize * nch * (int)sizeof(int16_t));
    int16_t *buf = (int16_t *)malloc(bytes);

    while (buf) {
        if (esp_codec_dev_read(s_mic_dev, buf, (int)bytes) == ESP_OK) {
            uint32_t sum0 = 0;
            uint32_t sum1 = 0;
            for (int i = 0; i < chunksize; i++) {
                int32_t v0 = buf[i * nch];
                sum0 += (uint32_t)(v0 < 0 ? -v0 : v0);
                if (nch > 1) {
                    int32_t v1 = buf[i * nch + 1];
                    sum1 += (uint32_t)(v1 < 0 ? -v1 : v1);
                }
            }
            s_ch0_avg = chunksize > 0 ? (sum0 / (uint32_t)chunksize) : 0;
            s_ch1_avg = (chunksize > 0 && nch > 1) ? (sum1 / (uint32_t)chunksize) : 0;
            if (!s_muted) {
                s_afe_handle->feed(s_afe_data, buf);
            }
        } else {
            vTaskDelay(pdMS_TO_TICKS(10));
        }
    }
    vTaskDelete(NULL);
}

static void afe_fetch_task(void *arg)
{
    (void)arg;
    int64_t turn_start_us = 0;
    int64_t silence_start_us = 0;
    int64_t last_mute_poll_us = 0;
    int64_t last_diag_us = 0;
    uint32_t diag_afe_peak = 0;
    bool saw_speech = false;

    while (true) {
        int64_t loop_now_us = esp_timer_get_time();
        if ((loop_now_us - last_mute_poll_us) >= 120000) {
            last_mute_poll_us = loop_now_us;
            bool hw_muted = (gpio_get_level(GPIO_NUM_1) == 0);
            if (hw_muted != s_muted) {
                ESP_LOGI(TAG, "Hardware mute switch changed: %s", hw_muted ? "MUTED" : "UNMUTED");
                homer_audio_set_muted(hw_muted);
            }
        }

        if (s_manual_trigger && !s_capturing && !s_muted) {
            s_manual_trigger = false;
            start_capture_turn("touch");
            turn_start_us = esp_timer_get_time();
            silence_start_us = 0;
            saw_speech = false;
        }

        afe_fetch_result_t *res = s_afe_handle->fetch(s_afe_data);
        if (!res || res->ret_value == ESP_FAIL) {
            vTaskDelay(pdMS_TO_TICKS(5));
            continue;
        }

        if (s_muted) {
            s_capturing = false;
            continue;
        }

        size_t samples = (size_t)res->data_size / sizeof(int16_t);
        uint32_t afe_avg = 0;
        if (samples > 0) {
            uint32_t sum_abs = 0;
            for (size_t i = 0; i < samples; i++) {
                int32_t v = res->data[i];
                sum_abs += (uint32_t)(v < 0 ? -v : v);
            }
            afe_avg = sum_abs / (uint32_t)samples;
            if (afe_avg > diag_afe_peak) diag_afe_peak = afe_avg;
        }

        if ((loop_now_us - last_diag_us) >= 3000000) {
            last_diag_us = loop_now_us;
            float mww_peak = homer_mww_take_peak_prob();
            if (diag_afe_peak > 40 || mww_peak >= 0.05f || s_capturing) {
                ESP_LOGI(
                    TAG,
                    "[diag] ch0=%lu ch1=%lu afe_peak=%lu vad=%d mww_peak=%.3f capturing=%d",
                    (unsigned long)s_ch0_avg,
                    (unsigned long)s_ch1_avg,
                    (unsigned long)diag_afe_peak,
                    (int)res->vad_state,
                    mww_peak,
                    s_capturing ? 1 : 0
                );
            }
            diag_afe_peak = 0;
        }

        if (!s_capturing) {
            if (samples > 0 && homer_mww_feed(res->data, samples)) {
                ESP_LOGI(TAG, "microWakeWord '%s' detected!", homer_mww_get_active_name());
                start_capture_turn("wake_word");
                turn_start_us = esp_timer_get_time();
                silence_start_us = 0;
                saw_speech = false;
            }
            continue;
        }

        if (s_capturing) {
            if (samples > 0) {
                uint32_t lvl = afe_avg / 45;
                if (lvl > 100) lvl = 100;
                homer_ui_set_audio_level((uint8_t)lvl);

                homer_net_send_audio(res->data, samples);
            }

            int64_t now_us = esp_timer_get_time();
            if (res->vad_state == VAD_SPEECH) {
                saw_speech = true;
                silence_start_us = 0;
            } else if (saw_speech) {
                if (silence_start_us == 0) {
                    silence_start_us = now_us;
                } else if ((now_us - silence_start_us) >= 650000) {
                    // 650ms post-speech silence -> fast endpointing
                    s_capturing = false;
                    homer_ui_set_audio_level(0);
                    homer_mww_reset();
                    homer_ui_set_state(HOMER_UI_PROCESSING, "Thinking...", "Routing decision", 0);
                    homer_net_send_eos(s_turn_id, "vad");
                }
            }

            // Hard max capture duration: 6 seconds
            if (s_capturing && (now_us - turn_start_us) >= 6000000) {
                s_capturing = false;
                homer_ui_set_audio_level(0);
                homer_mww_reset();
                homer_ui_set_state(HOMER_UI_PROCESSING, "Thinking...", "Routing decision", 0);
                homer_net_send_eos(s_turn_id, "timeout");
            }
        }
    }
}

void homer_audio_init(void)
{
    s_spk_mutex = xSemaphoreCreateMutex();

    // Configure physical BOX-3 top mute switch status line (GPIO1, active LOW = muted)
    gpio_config_t mute_gpio = {
        .pin_bit_mask = 1ULL << GPIO_NUM_1,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&mute_gpio);

    bsp_i2c_init();
    bsp_audio_init(NULL);

    s_mic_dev = bsp_audio_codec_microphone_init();
    s_spk_dev = bsp_audio_codec_speaker_init();

    // Match official esp-box-3 BSP: open BOTH speaker (ES8311) and mic (ES7210)
    // with the exact same stereo 16kHz 16-bit format so the shared I2S clock never shifts!
    esp_codec_dev_sample_info_t fs = {
        .sample_rate = 16000,
        .channel = 2,
        .bits_per_sample = 16,
    };
    if (s_spk_dev) {
        if (esp_codec_dev_open(s_spk_dev, &fs) == ESP_OK) {
            esp_codec_dev_set_out_vol(s_spk_dev, 75);
        } else {
            ESP_LOGW(TAG, "Failed to open speaker codec");
            s_spk_dev = NULL;
        }
    }
    if (s_mic_dev) {
        if (esp_codec_dev_open(s_mic_dev, &fs) == ESP_OK) {
            // IMPORTANT: esp_codec_dev_set_in_gain MUST be called AFTER esp_codec_dev_open()
            // (calling it before open fails silently and leaves ES7210 at 0 dB!).
            int gain_ret = esp_codec_dev_set_in_gain(s_mic_dev, 36.0f);
            ESP_LOGI(TAG, "ES7210 mic opened (16kHz stereo), set_in_gain(36dB) ret=%d", gain_ret);
        } else {
            ESP_LOGW(TAG, "Failed to open mic codec");
            s_mic_dev = NULL;
        }
    }

    srmodel_list_t *models = esp_srmodel_init("model");
    afe_config_t *afe_cfg = afe_config_init("MM", models, AFE_TYPE_SR, AFE_MODE_LOW_COST);
    if (afe_cfg) {
        afe_cfg->wakenet_init = false;
        afe_cfg->wakenet_model_name = NULL;
        afe_cfg->vad_init = true;
        afe_cfg->vad_mode = VAD_MODE_1;
        afe_cfg->se_init = false;
        afe_cfg->aec_init = false;

        s_afe_handle = esp_afe_handle_from_config(afe_cfg);
        if (s_afe_handle) {
            s_afe_data = s_afe_handle->create_from_config(afe_cfg);
        }
        afe_config_free(afe_cfg);
    }

    if (s_afe_data && s_mic_dev) {
        xTaskCreatePinnedToCore(mic_feed_task, "homer_mic", 6144, NULL, 6, NULL, 0);
        xTaskCreatePinnedToCore(afe_fetch_task, "homer_afe", 16384, NULL, 5, NULL, 1);
        ESP_LOGI(TAG, "Audio front-end (VAD+SE) and microWakeWord initialized");
    } else {
        ESP_LOGE(TAG, "Failed to initialize AFE or microphone codec");
    }
}
