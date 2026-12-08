#define NOMINMAX
#include <windows.h>
#include <node_api.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Devices.Lights.h>
#include <winrt/Windows.UI.h>
#include <cstdint>
#include <string>
#include <algorithm>

using namespace winrt;
using namespace Windows::Devices::Enumeration;
using namespace Windows::Devices::Lights;
using namespace Windows::UI;

struct LampWork {
  napi_env env{};
  napi_async_work work{};
  napi_deferred deferred{};
  bool apply{};
  uint8_t r{}, g{}, b{};
  bool ok{}, connected{}, available{}, enabled{}, applied{};
  int lampCount{};
  std::string name{"Logitech G203 LIGHTSYNC"};
  std::string reason;
  std::string error;
};

static void setBool(napi_env env, napi_value obj, const char* key, bool value) {
  napi_value v; napi_get_boolean(env, value, &v); napi_set_named_property(env, obj, key, v);
}
static void setInt(napi_env env, napi_value obj, const char* key, int value) {
  napi_value v; napi_create_int32(env, value, &v); napi_set_named_property(env, obj, key, v);
}
static void setString(napi_env env, napi_value obj, const char* key, const std::string& value) {
  napi_value v; napi_create_string_utf8(env, value.c_str(), value.size(), &v); napi_set_named_property(env, obj, key, v);
}

static void executeLampWork(napi_env, void* data) {
  auto* w = static_cast<LampWork*>(data);
  bool apartmentInitialized = false;
  try {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    apartmentInitialized = true;

    const auto devices = DeviceInformation::FindAllAsync(LampArray::GetDeviceSelector()).get();
    LampArray target{ nullptr };
    std::string discoveredName;

    for (const auto& device : devices) {
      try {
        auto candidate = LampArray::FromIdAsync(device.Id()).get();
        if (candidate && candidate.HardwareVendorId() == 0x046D &&
            candidate.HardwareProductId() == 0xC092) {
          target = candidate;
          discoveredName = winrt::to_string(device.Name());
          break;
        }
      } catch (const winrt::hresult_error&) {
        // Una interfaz LampArray puede desaparecer mientras se enumera; probar la siguiente.
      }
    }

    if (!target) {
      w->reason = "Windows no enumeró el Logitech G203 como dispositivo LampArray (VID_046D, PID_C092).";
    } else {
      w->ok = true;
      w->connected = target.IsConnected();
      w->available = target.IsAvailable();
      w->enabled = target.IsEnabled();
      w->lampCount = target.LampCount();
      if (!discoveredName.empty()) w->name = discoveredName;

      if (w->apply) {
        if (!w->connected) {
          w->reason = "El G203 no está conectado según LampArray.";
        } else if (!w->available) {
          w->reason = "Windows no le concedió el control LampArray a NowPlaying. Revisá la prioridad de Iluminación dinámica.";
        } else if (!w->enabled) {
          w->reason = "LampArray está deshabilitado por Windows.";
        } else if (w->lampCount <= 0) {
          w->reason = "Windows detectó el G203 pero informó cero lámparas.";
        } else {
          const Windows::UI::Color color{ 255, w->r, w->g, w->b };
          for (int i = 0; i < w->lampCount; ++i) target.SetColorForIndex(i, color);
          w->applied = true;
          w->reason = "Windows aceptó el color para todas las lámparas enumeradas.";
        }
      }
    }
    if (apartmentInitialized) {
      winrt::uninit_apartment();
      apartmentInitialized = false;
    }
  } catch (const winrt::hresult_error& e) {
    w->error = winrt::to_string(e.message());
    w->reason = "Falló la API LampArray de Windows.";
  } catch (const std::exception& e) {
    w->error = e.what();
  } catch (...) {
    w->error = "Error nativo desconocido al consultar LampArray.";
  }
  if (apartmentInitialized) {
    try { winrt::uninit_apartment(); } catch (...) {}
  }
}

static void completeLampWork(napi_env env, napi_status status, void* data) {
  auto* w = static_cast<LampWork*>(data);
  napi_value result;
  napi_create_object(env, &result);
  setBool(env, result, "ok", status == napi_ok && w->ok);
  setBool(env, result, "connected", w->connected);
  setBool(env, result, "available", w->available);
  setBool(env, result, "enabled", w->enabled);
  setBool(env, result, "applied", w->applied);
  setInt(env, result, "lampCount", w->lampCount);
  setString(env, result, "name", w->name);
  if (!w->reason.empty()) setString(env, result, "reason", w->reason);
  if (!w->error.empty()) setString(env, result, "error", w->error);
  if (status != napi_ok && w->error.empty()) setString(env, result, "error", "La tarea nativa de LampArray fue cancelada.");
  if (w->applied) {
    char hex[8];
    std::snprintf(hex, sizeof(hex), "#%02X%02X%02X", w->r, w->g, w->b);
    setString(env, result, "color", hex);
  }
  napi_resolve_deferred(env, w->deferred, result);
  napi_delete_async_work(env, w->work);
  delete w;
}

static napi_value startLampWork(napi_env env, bool apply, uint8_t r = 0, uint8_t g = 0, uint8_t b = 0) {
  auto* w = new LampWork();
  w->env = env; w->apply = apply; w->r = r; w->g = g; w->b = b;
  napi_value promise, resourceName;
  napi_create_promise(env, &w->deferred, &promise);
  napi_create_string_utf8(env, apply ? "LampArray.applyColor" : "LampArray.getStatus", NAPI_AUTO_LENGTH, &resourceName);
  napi_create_async_work(env, nullptr, resourceName, executeLampWork, completeLampWork, w, &w->work);
  napi_queue_async_work(env, w->work);
  return promise;
}

static napi_value getStatus(napi_env env, napi_callback_info) {
  return startLampWork(env, false);
}

static napi_value applyColor(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 1) {
    napi_throw_type_error(env, nullptr, "Se esperaba un color hexadecimal.");
    return nullptr;
  }
  size_t length = 0;
  napi_get_value_string_utf8(env, argv[0], nullptr, 0, &length);
  std::string hex(length + 1, '\0');
  napi_get_value_string_utf8(env, argv[0], hex.data(), hex.size(), &length);
  hex.resize(length);
  if (!hex.empty() && hex[0] == '#') hex.erase(0, 1);
  if (hex.size() != 6 || !std::all_of(hex.begin(), hex.end(), [](unsigned char c) { return std::isxdigit(c) != 0; })) {
    napi_throw_type_error(env, nullptr, "El color debe tener el formato #RRGGBB.");
    return nullptr;
  }
  auto byteAt = [&hex](size_t offset) -> uint8_t {
    return static_cast<uint8_t>(std::stoul(hex.substr(offset, 2), nullptr, 16));
  };
  return startLampWork(env, true, byteAt(0), byteAt(2), byteAt(4));
}

static napi_value initialize(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
    { "getStatus", nullptr, getStatus, nullptr, nullptr, nullptr, napi_default, nullptr },
    { "applyColor", nullptr, applyColor, nullptr, nullptr, nullptr, napi_default, nullptr }
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initialize)
