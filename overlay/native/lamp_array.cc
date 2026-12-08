#include <napi.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Devices.Lights.h>
#include <winrt/Windows.UI.h>
#include <cstdint>
#include <cstdio>
#include <string>
#include <mutex>

using namespace winrt;
using namespace Windows::Devices::Enumeration;
using namespace Windows::Devices::Lights;
using namespace Windows::UI;

namespace {
// Keep one LampArray reference alive for the lifetime of the app process.
// Releasing the WinRT object after every SetColor call allowed Windows'
// Dynamic Lighting effect to immediately take over again.
std::mutex g_lampArrayMutex;
LampArray g_cachedLampArray{ nullptr };

struct ApartmentScope {
  ApartmentScope() { winrt::init_apartment(winrt::apartment_type::multi_threaded); }
  ~ApartmentScope() { winrt::uninit_apartment(); }
};

class LampArrayWorker final : public Napi::AsyncWorker {
 public:
  LampArrayWorker(Napi::Env env, bool apply, uint8_t red = 0, uint8_t green = 0, uint8_t blue = 0)
      : Napi::AsyncWorker(env, "NowPlaying LampArray"),
        deferred_(Napi::Promise::Deferred::New(env)),
        apply_(apply), red_(red), green_(green), blue_(blue) {}

  Napi::Promise Promise() const { return deferred_.Promise(); }

  void Execute() override {
    try {
      ApartmentScope apartment;
      // Serialize enumeration, cached-object access and SetColor across workers.
      std::lock_guard<std::mutex> lock(g_lampArrayMutex);

      if (g_cachedLampArray && !g_cachedLampArray.IsConnected()) {
        g_cachedLampArray = nullptr;
      }

      if (!g_cachedLampArray) {
        auto devices = DeviceInformation::FindAllAsync(LampArray::GetDeviceSelector()).get();
        for (const auto& info : devices) {
          auto lamp = LampArray::FromIdAsync(info.Id()).get();
          if (lamp.HardwareVendorId() != 0x046D || lamp.HardwareProductId() != 0xC092) {
            continue;
          }
          g_cachedLampArray = lamp;
          deviceName_ = winrt::to_string(info.Name());
          break;
        }
      }

      if (!g_cachedLampArray) {
        reason_ = "No se encontró el Logitech G203 (046D:C092) mediante LampArray.";
        return;
      }

      found_ = true;
      connected_ = g_cachedLampArray.IsConnected();
      enabled_ = g_cachedLampArray.IsEnabled();
      available_ = g_cachedLampArray.IsAvailable();
      lampCount_ = g_cachedLampArray.LampCount();

      if (apply_) {
        if (!connected_) {
          reason_ = "El G203 aparece desconectado para LampArray.";
          g_cachedLampArray = nullptr;
        } else if (!available_) {
          reason_ = "Windows todavía no concedió el control LampArray a NowPlaying.";
        } else if (!enabled_) {
          reason_ = "LampArray está deshabilitado en Windows.";
        } else {
          const Color color{ 255, red_, green_, blue_ };
          g_cachedLampArray.SetColor(color);
          applied_ = true;
        }
      }
    } catch (const winrt::hresult_error& error) {
      char hr[16];
      std::snprintf(hr, sizeof(hr), "%08X", static_cast<uint32_t>(error.code()));
      SetError(std::string("WinRT 0x") + hr + ": " + winrt::to_string(error.message()));
    } catch (const std::exception& error) {
      SetError(error.what());
    } catch (...) {
      SetError("Error nativo desconocido al acceder a LampArray.");
    }
  }
  void OnOK() override {
    Napi::Env env = Env();
    Napi::Object result = Napi::Object::New(env);
    result.Set("ok", Napi::Boolean::New(env, found_));
    result.Set("found", Napi::Boolean::New(env, found_));
    result.Set("name", Napi::String::New(env, deviceName_));
    result.Set("vendorId", Napi::Number::New(env, 0x046D));
    result.Set("productId", Napi::Number::New(env, 0xC092));
    result.Set("connected", Napi::Boolean::New(env, connected_));
    result.Set("available", Napi::Boolean::New(env, available_));
    result.Set("enabled", Napi::Boolean::New(env, enabled_));
    result.Set("lampCount", Napi::Number::New(env, lampCount_));
    result.Set("applied", Napi::Boolean::New(env, applied_));
    if (!reason_.empty()) result.Set("reason", Napi::String::New(env, reason_));
    if (applied_) {
      char hex[8];
      std::snprintf(hex, sizeof(hex), "#%02X%02X%02X", red_, green_, blue_);
      result.Set("color", Napi::String::New(env, hex));
    }
    deferred_.Resolve(result);
  }

  void OnError(const Napi::Error& error) override {
    deferred_.Reject(error.Value());
  }

 private:
  Napi::Promise::Deferred deferred_;
  bool apply_{false};
  uint8_t red_{0}, green_{0}, blue_{0};
  bool found_{false}, connected_{false}, available_{false}, enabled_{false}, applied_{false};
  uint32_t lampCount_{0};
  std::string deviceName_, reason_;
};

Napi::Value GetStatus(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  auto* worker = new LampArrayWorker(env, false);
  Napi::Promise promise = worker->Promise();
  worker->Queue();
  return promise;
}

Napi::Value SetColor(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsString()) {
    Napi::TypeError::New(env, "Se esperaba un color hexadecimal #RRGGBB.").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const std::string hex = info[0].As<Napi::String>().Utf8Value();
  std::string value = hex;
  if (!value.empty() && value[0] == '#') value.erase(0, 1);
  if (value.size() != 6) {
    Napi::TypeError::New(env, "El color debe tener formato #RRGGBB.").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  try {
    const auto red = static_cast<uint8_t>(std::stoul(value.substr(0, 2), nullptr, 16));
    const auto green = static_cast<uint8_t>(std::stoul(value.substr(2, 2), nullptr, 16));
    const auto blue = static_cast<uint8_t>(std::stoul(value.substr(4, 2), nullptr, 16));
    auto* worker = new LampArrayWorker(env, true, red, green, blue);
    Napi::Promise promise = worker->Promise();
    worker->Queue();
    return promise;
  } catch (...) {
    Napi::TypeError::New(env, "El color hexadecimal no es válido.").ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("getStatus", Napi::Function::New(env, GetStatus));
  exports.Set("setColor", Napi::Function::New(env, SetColor));
  return exports;
}
}  // namespace

NODE_API_MODULE(lamp_array, Init)
