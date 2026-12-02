#include "homer_mww.h"

#include <algorithm>
#include <climits>
#include <cstdio>
#include <cstring>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "mbedtls/sha256.h"

#include <frontend.h>
#include <frontend_util.h>

#include "tensorflow/lite/micro/micro_allocator.h"
#include "tensorflow/lite/micro/micro_interpreter.h"
#include "tensorflow/lite/micro/micro_mutable_op_resolver.h"
#include "tensorflow/lite/micro/micro_resource_variable.h"
#if __has_include("tensorflow/lite/micro/schema/schema_generated.h")
#include "tensorflow/lite/micro/schema/schema_generated.h"
#elif __has_include("tensorflow/lite/schema/schema_generated.h")
#include "tensorflow/lite/schema/schema_generated.h"
#endif

extern const uint8_t _binary_hey_jarvis_tflite_start[];
extern const uint8_t _binary_hey_jarvis_tflite_end[];

namespace {

static const char *TAG = "homer_mww";

constexpr int kSampleRate = 16000;
constexpr int kFeatureSliceSize = 40;
constexpr int kFeatureWindowMs = 30;
constexpr int kFeatureStepMs = 10;
constexpr int kSamplesPerStep = (kSampleRate * kFeatureStepMs) / 1000; // 160
constexpr size_t kVarArenaSize = 4096;
constexpr int kMaxResourceVars = 20;
constexpr int kMaxSlidingWindow = 32;
constexpr int kCooldownWindows = 20;
constexpr size_t kPcmBufCapacity = 2048;

static SemaphoreHandle_t s_mutex = nullptr;
static bool s_frontend_ready = false;
static FrontendState s_frontend_state;

static bool s_resolver_ready = false;
static tflite::MicroMutableOpResolver<20> s_op_resolver;

static uint8_t *s_model_buf = nullptr;
static uint8_t *s_tensor_arena = nullptr;
static uint8_t *s_var_arena = nullptr;
static tflite::MicroInterpreter *s_interpreter = nullptr;
static TfLiteTensor *s_input_tensor = nullptr;
static TfLiteTensor *s_output_tensor = nullptr;
static int s_stride = 3;

static char s_active_id[64] = "hey_jarvis";
static char s_active_name[64] = "Hey Jarvis";
static char s_active_sha256[65] = "";

static float s_prob_cutoff = 0.97f;
static int s_sliding_window = 5;
static uint8_t s_prob_ring[kMaxSlidingWindow] = {0};
static int s_prob_idx = 0;
static int s_prob_count = 0;
static int s_ignore_windows = 0;
static float s_peak_prob = 0.0f;

static int16_t s_pcm_buf[kPcmBufCapacity];
static size_t s_pcm_len = 0;
static int s_feature_slice_idx = 0;

void init_op_resolver()
{
    if (s_resolver_ready) return;
    s_op_resolver.AddCallOnce();
    s_op_resolver.AddVarHandle();
    s_op_resolver.AddReshape();
    s_op_resolver.AddReadVariable();
    s_op_resolver.AddStridedSlice();
    s_op_resolver.AddConcatenation();
    s_op_resolver.AddAssignVariable();
    s_op_resolver.AddConv2D();
    s_op_resolver.AddMul();
    s_op_resolver.AddAdd();
    s_op_resolver.AddMean();
    s_op_resolver.AddFullyConnected();
    s_op_resolver.AddLogistic();
    s_op_resolver.AddQuantize();
    s_op_resolver.AddDepthwiseConv2D();
    s_op_resolver.AddAveragePool2D();
    s_op_resolver.AddMaxPool2D();
    s_op_resolver.AddPad();
    s_op_resolver.AddPack();
    s_op_resolver.AddSplitV();
    s_resolver_ready = true;
}

bool init_frontend()
{
    if (s_frontend_ready) {
        FrontendFreeStateContents(&s_frontend_state);
        s_frontend_ready = false;
    }

    FrontendConfig cfg;
    FrontendFillConfigWithDefaults(&cfg);
    cfg.window.size_ms = kFeatureWindowMs;
    cfg.window.step_size_ms = kFeatureStepMs;
    cfg.filterbank.num_channels = kFeatureSliceSize;
    cfg.filterbank.lower_band_limit = 125.0f;
    cfg.filterbank.upper_band_limit = 7500.0f;
    cfg.noise_reduction.smoothing_bits = 10;
    cfg.noise_reduction.even_smoothing = 0.025f;
    cfg.noise_reduction.odd_smoothing = 0.06f;
    cfg.noise_reduction.min_signal_remaining = 0.05f;
    cfg.pcan_gain_control.enable_pcan = 1;
    cfg.pcan_gain_control.strength = 0.95f;
    cfg.pcan_gain_control.offset = 80.0f;
    cfg.pcan_gain_control.gain_bits = 21;
    cfg.log_scale.enable_log = 1;
    cfg.log_scale.scale_shift = 6;

    if (!FrontendPopulateState(&cfg, &s_frontend_state, kSampleRate)) {
        ESP_LOGE(TAG, "Failed to populate micro speech frontend state");
        return false;
    }
    s_frontend_ready = true;
    return true;
}

void compute_sha256_hex(const uint8_t *data, size_t len, char out_hex[65])
{
    uint8_t digest[32];
    mbedtls_sha256(data, len, digest, 0);
    for (int i = 0; i < 32; i++) {
        snprintf(out_hex + (i * 2), 3, "%02x", digest[i]);
    }
    out_hex[64] = '\0';
}

void teardown_model_locked()
{
    if (s_interpreter) {
        delete s_interpreter;
        s_interpreter = nullptr;
    }
    s_input_tensor = nullptr;
    s_output_tensor = nullptr;

    if (s_tensor_arena) {
        heap_caps_free(s_tensor_arena);
        s_tensor_arena = nullptr;
    }
    if (s_var_arena) {
        heap_caps_free(s_var_arena);
        s_var_arena = nullptr;
    }
    if (s_model_buf) {
        heap_caps_free(s_model_buf);
        s_model_buf = nullptr;
    }
}

void reset_state_locked()
{
    s_pcm_len = 0;
    s_feature_slice_idx = 0;
    s_prob_idx = 0;
    s_prob_count = 0;
    s_ignore_windows = kCooldownWindows;
    memset(s_prob_ring, 0, sizeof(s_prob_ring));
    if (s_frontend_ready) {
        FrontendReset(&s_frontend_state);
    }
}

} // namespace

extern "C" esp_err_t homer_mww_init(void)
{
    if (!s_mutex) {
        s_mutex = xSemaphoreCreateMutex();
        if (!s_mutex) return ESP_ERR_NO_MEM;
    }

    init_op_resolver();
    if (!init_frontend()) {
        return ESP_FAIL;
    }

    const size_t embedded_len = static_cast<size_t>(_binary_hey_jarvis_tflite_end - _binary_hey_jarvis_tflite_start);
    ESP_LOGI(TAG, "Loading embedded microWakeWord model 'Hey Jarvis' (%u bytes)", (unsigned)embedded_len);
    return homer_mww_load_model(
        "hey_jarvis",
        "Hey Jarvis",
        _binary_hey_jarvis_tflite_start,
        embedded_len,
        0.97f,
        5,
        22860
    );
}

extern "C" esp_err_t homer_mww_load_model(
    const char *id,
    const char *name,
    const uint8_t *tflite_data,
    size_t tflite_len,
    float probability_cutoff,
    int sliding_window_size,
    size_t tensor_arena_size
)
{
    if (!s_mutex || !tflite_data || tflite_len < 16) {
        return ESP_ERR_INVALID_ARG;
    }

    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(2000)) != pdTRUE) {
        return ESP_ERR_TIMEOUT;
    }

    init_op_resolver();
    if (!s_frontend_ready && !init_frontend()) {
        xSemaphoreGive(s_mutex);
        return ESP_FAIL;
    }

    // Allocate and copy new model into PSRAM
    uint8_t *new_model_buf = static_cast<uint8_t *>(
        heap_caps_malloc(tflite_len, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
    );
    if (!new_model_buf) {
        ESP_LOGE(TAG, "Failed to allocate %u bytes in PSRAM for wake word model", (unsigned)tflite_len);
        xSemaphoreGive(s_mutex);
        return ESP_ERR_NO_MEM;
    }
    memcpy(new_model_buf, tflite_data, tflite_len);

    const tflite::Model *model = tflite::GetModel(new_model_buf);
    if (!model || model->version() != TFLITE_SCHEMA_VERSION) {
        ESP_LOGE(TAG, "Invalid TFLite schema version");
        heap_caps_free(new_model_buf);
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_ARG;
    }

    // Generous PSRAM arenas (BOX-3 has 16MB Octal PSRAM)
    size_t arena_bytes = std::max<size_t>(tensor_arena_size * 2, 81920);
    arena_bytes = (arena_bytes + 15) & ~static_cast<size_t>(15);

    uint8_t *new_tensor_arena = static_cast<uint8_t *>(
        heap_caps_aligned_alloc(16, arena_bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
    );
    uint8_t *new_var_arena = static_cast<uint8_t *>(
        heap_caps_aligned_alloc(16, kVarArenaSize, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)
    );

    if (!new_tensor_arena || !new_var_arena) {
        ESP_LOGE(TAG, "Failed to allocate TFLM arenas (%u bytes)", (unsigned)arena_bytes);
        if (new_tensor_arena) heap_caps_free(new_tensor_arena);
        if (new_var_arena) heap_caps_free(new_var_arena);
        heap_caps_free(new_model_buf);
        xSemaphoreGive(s_mutex);
        return ESP_ERR_NO_MEM;
    }

    tflite::MicroAllocator *ma = tflite::MicroAllocator::Create(new_var_arena, kVarArenaSize);
    tflite::MicroResourceVariables *rv = ma ? tflite::MicroResourceVariables::Create(ma, kMaxResourceVars) : nullptr;
    if (!rv) {
        ESP_LOGE(TAG, "Failed to create MicroResourceVariables");
        heap_caps_free(new_tensor_arena);
        heap_caps_free(new_var_arena);
        heap_caps_free(new_model_buf);
        xSemaphoreGive(s_mutex);
        return ESP_FAIL;
    }

    auto *new_interp = new tflite::MicroInterpreter(
        model,
        s_op_resolver,
        new_tensor_arena,
        arena_bytes,
        rv
    );

    if (new_interp->AllocateTensors() != kTfLiteOk) {
        ESP_LOGE(TAG, "AllocateTensors() failed (arena=%u bytes)", (unsigned)arena_bytes);
        delete new_interp;
        heap_caps_free(new_tensor_arena);
        heap_caps_free(new_var_arena);
        heap_caps_free(new_model_buf);
        xSemaphoreGive(s_mutex);
        return ESP_FAIL;
    }

    TfLiteTensor *in_t = new_interp->input(0);
    TfLiteTensor *out_t = new_interp->output(0);
    if (!in_t || !out_t || in_t->type != kTfLiteInt8 || out_t->type != kTfLiteUInt8 ||
        in_t->dims->size < 3 || in_t->dims->data[2] != kFeatureSliceSize) {
        ESP_LOGE(
            TAG,
            "Unexpected tensor layout: in_type=%d out_type=%d dims=%d",
            in_t ? in_t->type : -1,
            out_t ? out_t->type : -1,
            (in_t && in_t->dims) ? in_t->dims->size : -1
        );
        delete new_interp;
        heap_caps_free(new_tensor_arena);
        heap_caps_free(new_var_arena);
        heap_caps_free(new_model_buf);
        xSemaphoreGive(s_mutex);
        return ESP_ERR_INVALID_ARG;
    }

    // Swap in new model cleanly
    teardown_model_locked();

    s_model_buf = new_model_buf;
    s_tensor_arena = new_tensor_arena;
    s_var_arena = new_var_arena;
    s_interpreter = new_interp;
    s_input_tensor = in_t;
    s_output_tensor = out_t;
    s_stride = std::max(1, in_t->dims->data[1]);

    s_prob_cutoff = std::clamp(probability_cutoff, 0.1f, 0.999f);
    s_sliding_window = std::clamp(sliding_window_size, 1, kMaxSlidingWindow);

    if (id && id[0]) {
        strncpy(s_active_id, id, sizeof(s_active_id) - 1);
        s_active_id[sizeof(s_active_id) - 1] = '\0';
    }
    if (name && name[0]) {
        strncpy(s_active_name, name, sizeof(s_active_name) - 1);
        s_active_name[sizeof(s_active_name) - 1] = '\0';
    }
    compute_sha256_hex(s_model_buf, tflite_len, s_active_sha256);

    reset_state_locked();
    s_ignore_windows = 5; // brief warm-up after model load

    ESP_LOGI(
        TAG,
        "microWakeWord ready: '%s' (id=%s, stride=%d, cutoff=%.2f, window=%d, arena_used=%u/%u)",
        s_active_name,
        s_active_id,
        s_stride,
        s_prob_cutoff,
        s_sliding_window,
        (unsigned)s_interpreter->arena_used_bytes(),
        (unsigned)arena_bytes
    );

    xSemaphoreGive(s_mutex);
    return ESP_OK;
}

extern "C" bool homer_mww_feed(const int16_t *pcm16k, size_t samples)
{
    if (!pcm16k || samples == 0 || !s_mutex) return false;

    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(10)) != pdTRUE) {
        return false;
    }

    if (!s_interpreter || !s_input_tensor || !s_output_tensor || !s_frontend_ready) {
        xSemaphoreGive(s_mutex);
        return false;
    }

    bool detected = false;
    size_t offset = 0;

    while (offset < samples && !detected) {
        size_t space = kPcmBufCapacity - s_pcm_len;
        if (space == 0) {
            // Drop oldest if ever overflowed
            s_pcm_len = 0;
            space = kPcmBufCapacity;
        }
        size_t to_copy = std::min(space, samples - offset);
        memcpy(s_pcm_buf + s_pcm_len, pcm16k + offset, to_copy * sizeof(int16_t));
        s_pcm_len += to_copy;
        offset += to_copy;

        while (s_pcm_len >= kSamplesPerStep && !detected) {
            size_t num_samples_read = 0;
            FrontendOutput out = FrontendProcessSamples(
                &s_frontend_state,
                s_pcm_buf,
                s_pcm_len,
                &num_samples_read
            );

            if (num_samples_read > 0) {
                if (num_samples_read < s_pcm_len) {
                    memmove(
                        s_pcm_buf,
                        s_pcm_buf + num_samples_read,
                        (s_pcm_len - num_samples_read) * sizeof(int16_t)
                    );
                }
                s_pcm_len -= num_samples_read;
            }

            if (out.size == kFeatureSliceSize) {
                int8_t *in_data = s_input_tensor->data.int8;
                int base_idx = s_feature_slice_idx * kFeatureSliceSize;

                // Exact microWakeWord uint16 -> int8 feature scaling
                constexpr int32_t kValueScale = 256;
                constexpr int32_t kValueDiv = 666;
                for (int i = 0; i < kFeatureSliceSize; i++) {
                    int32_t v = ((static_cast<int32_t>(out.values[i]) * kValueScale) + (kValueDiv / 2)) / kValueDiv;
                    v += INT8_MIN;
                    if (v < INT8_MIN) v = INT8_MIN;
                    if (v > INT8_MAX) v = INT8_MAX;
                    in_data[base_idx + i] = static_cast<int8_t>(v);
                }

                s_feature_slice_idx++;
                if (s_feature_slice_idx >= s_stride) {
                    s_feature_slice_idx = 0;

                    if (s_interpreter->Invoke() == kTfLiteOk) {
                        uint8_t prob = s_output_tensor->data.uint8[0];
                        float pf = static_cast<float>(prob) / 255.0f;
                        if (pf > s_peak_prob) {
                            s_peak_prob = pf;
                        }
                        s_prob_ring[s_prob_idx] = prob;
                        s_prob_idx = (s_prob_idx + 1) % s_sliding_window;
                        if (s_prob_count < s_sliding_window) {
                            s_prob_count++;
                        }

                        if (s_ignore_windows > 0) {
                            s_ignore_windows--;
                        } else if (s_prob_count >= s_sliding_window) {
                            uint32_t sum = 0;
                            for (int i = 0; i < s_sliding_window; i++) {
                                sum += s_prob_ring[i];
                            }
                            uint32_t threshold = static_cast<uint32_t>(s_prob_cutoff * 255.0f) *
                                                 static_cast<uint32_t>(s_sliding_window);
                            if (sum > threshold) {
                                float avg = static_cast<float>(sum) / (255.0f * static_cast<float>(s_sliding_window));
                                ESP_LOGI(
                                    TAG,
                                    "Wake word '%s' detected! avg=%.3f (cutoff=%.2f)",
                                    s_active_name,
                                    avg,
                                    s_prob_cutoff
                                );
                                detected = true;
                                reset_state_locked();
                            }
                        }
                    }
                }
            }

            if (num_samples_read == 0) {
                break;
            }
        }
    }

    xSemaphoreGive(s_mutex);
    return detected;
}

extern "C" void homer_mww_reset(void)
{
    if (!s_mutex) return;
    if (xSemaphoreTake(s_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        reset_state_locked();
        xSemaphoreGive(s_mutex);
    }
}

extern "C" const char *homer_mww_get_active_id(void)
{
    return s_active_id;
}

extern "C" const char *homer_mww_get_active_name(void)
{
    return s_active_name;
}

extern "C" const char *homer_mww_get_active_sha256(void)
{
    return s_active_sha256;
}

extern "C" float homer_mww_take_peak_prob(void)
{
    float p = s_peak_prob;
    s_peak_prob = 0.0f;
    return p;
}
