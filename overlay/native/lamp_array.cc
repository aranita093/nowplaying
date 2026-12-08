[Reading 394 lines from start (total: 394 lines, 0 remaining)]

﻿#include <napi.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Devices.Lights.h>
#include <winrt/Windows.UI.h>
#include <cstdint>
#include <cstdio>
#include <string>
#include <mutex>
#include <vector>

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
        reason_ = "No se encontrÃ³ el Logitech G203 (046D:C092) mediante LampArray.";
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
          reason_ = "Windows todavÃ­a no concediÃ³ el control LampArray a NowPlaying.";
        } else if (!enabled_) {
          reason_ = "LampArray estÃ¡ deshabilitado en Windows.";
        } else {
          const Color color{ 255, red_, green_, blue_ };
          g_cachedLampArray.SetColor(color);
          applied_ = true;
        }
      }
    } catch (const winrt::hresult_error& error) {
      SetError("WinRT 0x" + std::to_string(static_cast<uint32_t>(error.code())) + ": " + winrt::to_string(error.message()));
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

struct LampSnapshot {
  uint32_t index, redLevels, greenLevels, blueLevels, gainLevels, purposes;
  float x, y, z;
  uint8_t whiteR, whiteG, whiteB;
};

class LampArrayDetailsWorker final : public Napi::AsyncWorker {
 public:
  explicit LampArrayDetailsWorker(Napi::Env env)
      : Napi::AsyncWorker(env, "NowPlaying LampArray details"),
        deferred_(Napi::Promise::Deferred::New(env)) {}
  Napi::Promise Promise() const { return deferred_.Promise(); }

  void Execute() override {
    try {
      ApartmentScope apartment;
      std::lock_guard<std::mutex> lock(g_lampArrayMutex);
      if (g_cachedLampArray && !g_cachedLampArray.IsConnected()) g_cachedLampArray = nullptr;
      if (!g_cachedLampArray) {
        auto devices = DeviceInformation::FindAllAsync(LampArray::GetDeviceSelector()).get();
        for (const auto& info : devices) {
          auto lamp = LampArray::FromIdAsync(info.Id()).get();
          if (lamp.HardwareVendorId() != 0x046D || lamp.HardwareProductId() != 0xC092) continue;
          g_cachedLampArray = lamp;
          deviceName_ = winrt::to_string(info.Name());
          break;
        }
      }
      if (!g_cachedLampArray) { reason_ = "No se encontró el Logitech G203 mediante LampArray."; return; }
      found_ = true;
      connected_ = g_cachedLampArray.IsConnected();
      available_ = g_cachedLampArray.IsAvailable();
      enabled_ = g_cachedLampArray.IsEnabled();
      lampCount_ = g_cachedLampArray.LampCount();
      brightness_ = g_cachedLampArray.BrightnessLevel();
      auto bounds = g_cachedLampArray.BoundingBox();
      boundsX_ = bounds.x; boundsY_ = bounds.y; boundsZ_ = bounds.z;
      const Color white{ 255, 255, 255, 255 };
      for (uint32_t i = 0; i < lampCount_; ++i) {
        const auto info = g_cachedLampArray.GetLampInfo(static_cast<int32_t>(i));
        const auto pos = info.Position();
        const auto nearest = info.GetNearestSupportedColor(white);
        lamps_.push_back({
          info.Index(), info.RedLevelCount(), info.GreenLevelCount(), info.BlueLevelCount(),
          info.GainLevelCount(), static_cast<uint32_t>(info.Purposes()),
          pos.x, pos.y, pos.z, nearest.R, nearest.G, nearest.B
        });
      }
    } catch (const winrt::hresult_error& error) {
      SetError("WinRT 0x" + std::to_string(static_cast<uint32_t>(error.code())) + ": " + winrt::to_string(error.message()));
    } catch (const std::exception& error) { SetError(error.what()); }
      catch (...) { SetError("Error nativo desconocido al consultar las lámparas."); }
  }

  void OnOK() override {
    Napi::Env env = Env();
    Napi::Object result = Napi::Object::New(env);
    result.Set("ok", Napi::Boolean::New(env, found_));
    result.Set("found", Napi::Boolean::New(env, found_));
    result.Set("name", Napi::String::New(env, deviceName_));
    result.Set("connected", Napi::Boolean::New(env, connected_));
    result.Set("available", Napi::Boolean::New(env, available_));
    result.Set("enabled", Napi::Boolean::New(env, enabled_));
    result.Set("lampCount", Napi::Number::New(env, lampCount_));
    result.Set("brightnessLevel", Napi::Number::New(env, brightness_));
    Napi::Object bounds = Napi::Object::New(env);
    bounds.Set("x", Napi::Number::New(env, boundsX_));
    bounds.Set("y", Napi::Number::New(env, boundsY_));
    bounds.Set("z", Napi::Number::New(env, boundsZ_));
    result.Set("boundingBox", bounds);
    Napi::Array lamps = Napi::Array::New(env, lamps_.size());
    for (size_t i = 0; i < lamps_.size(); ++i) {
      const auto& lamp = lamps_[i];
      Napi::Object item = Napi::Object::New(env);
      item.Set("index", Napi::Number::New(env, lamp.index));
      item.Set("redLevelCount", Napi::Number::New(env, lamp.redLevels));
      item.Set("greenLevelCount", Napi::Number::New(env, lamp.greenLevels));
      item.Set("blueLevelCount", Napi::Number::New(env, lamp.blueLevels));
      item.Set("gainLevelCount", Napi::Number::New(env, lamp.gainLevels));
      item.Set("purposes", Napi::Number::New(env, lamp.purposes));
      Napi::Object position = Napi::Object::New(env);
      position.Set("x", Napi::Number::New(env, lamp.x));
      position.Set("y", Napi::Number::New(env, lamp.y));
      position.Set("z", Napi::Number::New(env, lamp.z));
      item.Set("position", position);
      char nearestHex[8];
      std::snprintf(nearestHex, sizeof(nearestHex), "#%02X%02X%02X", lamp.whiteR, lamp.whiteG, lamp.whiteB);
      item.Set("nearestWhite", Napi::String::New(env, nearestHex));
      lamps.Set(static_cast<uint32_t>(i), item);
    }
    result.Set("lamps", lamps);
    if (!reason_.empty()) result.Set("reason", Napi::String::New(env, reason_));
    deferred_.Resolve(result);
  }
  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

 private:
  Napi::Promise::Deferred deferred_;
  bool found_{false}, connected_{false}, available_{false}, enabled_{false};
  uint32_t lampCount_{0};
  float brightness_{0}, boundsX_{0}, boundsY_{0}, boundsZ_{0};
  std::string deviceName_, reason_;
  std::vector<LampSnapshot> lamps_;
};

class LampArrayIndexWorker final : public Napi::AsyncWorker {
 public:
  LampArrayIndexWorker(Napi::Env env, int32_t index, uint8_t red, uint8_t green, uint8_t blue)
      : Napi::AsyncWorker(env, "NowPlaying LampArray index"),
        deferred_(Napi::Promise::Deferred::New(env)),
        index_(index), red_(red), green_(green), blue_(blue) {}
  Napi::Promise Promise() const { return deferred_.Promise(); }

  void Execute() override {
    try {
      ApartmentScope apartment;
      std::lock_guard<std::mutex> lock(g_lampArrayMutex);
      if (g_cachedLampArray && !g_cachedLampArray.IsConnected()) g_cachedLampArray = nullptr;
      if (!g_cachedLampArray) {
        auto devices = DeviceInformation::FindAllAsync(LampArray::GetDeviceSelector()).get();
        for (const auto& info : devices) {
          auto lamp = LampArray::FromIdAsync(info.Id()).get();
          if (lamp.HardwareVendorId() != 0x046D || lamp.HardwareProductId() != 0xC092) continue;
          g_cachedLampArray = lamp;
          break;
        }
      }
      if (!g_cachedLampArray) { reason_ = "No se encontró el Logitech G203 mediante LampArray."; return; }
      lampCount_ = g_cachedLampArray.LampCount();
      connected_ = g_cachedLampArray.IsConnected();
      available_ = g_cachedLampArray.IsAvailable();
      enabled_ = g_cachedLampArray.IsEnabled();
      if (index_ < 0 || static_cast<uint32_t>(index_) >= lampCount_) {
        reason_ = "Índice de lámpara fuera de rango.";
        return;
      }
      if (!connected_ || !available_ || !enabled_) {
        reason_ = !connected_ ? "El G203 está desconectado." : (!available_ ? "Windows no concedió el control LampArray a NowPlaying." : "LampArray está deshabilitado.");
        return;
      }
      const Color desired{ 255, red_, green_, blue_ };
      const auto info = g_cachedLampArray.GetLampInfo(index_);
      const auto nearest = info.GetNearestSupportedColor(desired);
      nearestR_ = nearest.R; nearestG_ = nearest.G; nearestB_ = nearest.B;
      g_cachedLampArray.SetColorForIndex(index_, desired);
      applied_ = true;
    } catch (const winrt::hresult_error& error) {
      SetError("WinRT 0x" + std::to_string(static_cast<uint32_t>(error.code())) + ": " + winrt::to_string(error.message()));
    } catch (const std::exception& error) { SetError(error.what()); }
      catch (...) { SetError("Error nativo desconocido al cambiar una lámpara."); }
  }

  void OnOK() override {
    Napi::Env env = Env();
    Napi::Object result = Napi::Object::New(env);
    result.Set("ok", Napi::Boolean::New(env, applied_));
    result.Set("applied", Napi::Boolean::New(env, applied_));
    result.Set("index", Napi::Number::New(env, index_));
    result.Set("lampCount", Napi::Number::New(env, lampCount_));
    result.Set("connected", Napi::Boolean::New(env, connected_));
    result.Set("available", Napi::Boolean::New(env, available_));
    result.Set("enabled", Napi::Boolean::New(env, enabled_));
    if (applied_) {
      char requested[8], nearest[8];
      std::snprintf(requested, sizeof(requested), "#%02X%02X%02X", red_, green_, blue_);
      std::snprintf(nearest, sizeof(nearest), "#%02X%02X%02X", nearestR_, nearestG_, nearestB_);
      result.Set("color", Napi::String::New(env, requested));
      result.Set("nearestSupportedColor", Napi::String::New(env, nearest));
    }
    if (!reason_.empty()) result.Set("reason", Napi::String::New(env, reason_));
    deferred_.Resolve(result);
  }
  void OnError(const Napi::Error& error) override { deferred_.Reject(error.Value()); }

 private:
  Napi::Promise::Deferred deferred_;
  int32_t index_;
  uint8_t red_, green_, blue_, nearestR_{0}, nearestG_{0}, nearestB_{0};
  uint32_t lampCount_{0};
  bool connected_{false}, available_{false}, enabled_{false}, applied_{false};
  std::string reason_;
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
    Napi::TypeError::New(env, "El color hexadecimal no es vÃ¡lido.").ThrowAsJavaScriptException();
    return env.Undefined();
  }
}

Napi::Value GetLampDetails(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  auto* worker = new LampArrayDetailsWorker(env);
  Napi::Promise promise = worker->Promise();
  worker->Queue();
  return promise;
}

Napi::Value SetColorForIndex(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsNumber() || !info[1].IsString()) {
    Napi::TypeError::New(env, "Se esperaba un índice y un color hexadecimal #RRGGBB.").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const int32_t index = info[0].As<Napi::Number>().Int32Value();
  const std::string hex = info[1].As<Napi::String>().Utf8Value();
  std::string value = hex;
  if (!value.empty() && value[0] == '#') value.erase(0, 1);
  if (index < 0 || value.size() != 6) {
    Napi::TypeError::New(env, "Índice o color inválido.").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  try {
    const auto red = static_cast<uint8_t>(std::stoul(value.substr(0, 2), nullptr, 16));
    const auto green = static_cast<uint8_t>(std::stoul(value.substr(2, 2), nullptr, 16));
    const auto blue = static_cast<uint8_t>(std::stoul(value.substr(4, 2), nullptr, 16));
    auto* worker = new LampArrayIndexWorker(env, index, red, green, blue);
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
  exports.Set("getLampDetails", Napi::Function::New(env, GetLampDetails));
  exports.Set("setColorForIndex", Napi::Function::New(env, SetColorForIndex));
  return exports;
}
}  // namespace

NODE_API_MODULE(lamp_array, Init)


[executed on device: LaMaleducada (42bacefe-17ab-4d76-a394-8d120db4259d)]