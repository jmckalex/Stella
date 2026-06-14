//============================================================================
//
//   SSSS    tt          lll  lll
//  SS  SS   tt           ll   ll
//  SS     tttttt  eeee   ll   ll   aaaa
//   SSSS    tt   ee  ee  ll   ll      aa
//      SS   tt   eeeeee  ll   ll   aaaaa  --  "An Atari 2600 VCS Emulator"
//  SS  SS   tt   ee      ll   ll  aa  aa
//   SSSS     ttt  eeeee llll llll  aaaaa
//
// Copyright (c) 1995-2024 by Bradford W. Mott, Stephen Anthony
// and the Stella Team
//
// See the file "License.txt" for information on usage and redistribution of
// this file, and for a DISCLAIMER OF ALL WARRANTIES.
//============================================================================

//
// WebAssembly / Emscripten front end for Stella.
//
// This file plays the same role that libretro.cxx plays for the libretro
// port: it drives the (frontend-agnostic) StellaLIBRETRO wrapper, one frame
// at a time, and exposes a small C ABI that the browser-side JavaScript glue
// (web/stella.js) calls into via Emscripten's cwrap/ccall.
//
// The heavy lifting -- the actual 2600 emulation, the non-SDL framebuffer
// backend, the audio queue and event injection -- is all reused unchanged
// from the libretro backend (compiled with -D__LIB_RETRO__).  All that lives
// here is:
//
//   * conversion of the core's XRGB8888 frame into the RGBA byte order that
//     a browser <canvas> ImageData expects, and
//   * a stable, integer-based input API so the JS side never needs to know
//     about the internal Event::Type enum.
//

#include <vector>
#include <string>
#include <cstring>

#include <emscripten.h>

#include "bspf.hxx"
#include "StellaLIBRETRO.hxx"
#include "OSystem.hxx"
#include "Console.hxx"
#include "Props.hxx"
#include "Control.hxx"
#include "Settings.hxx"
#include "FSNode.hxx"
#include "TimerManager.hxx"
#include "Event.hxx"
#include "NTSCFilter.hxx"

// The single emulator instance, mirroring the `static StellaLIBRETRO stella`
// in libretro.cxx.
static StellaLIBRETRO stella;

// Tightly packed RGBA8888 framebuffer handed to the canvas.  Sized to the
// maximum possible output once a console exists, then reused every frame.
static std::vector<uInt32> frameRGBA;
static uInt32 frameWidth = 0;
static uInt32 frameHeight = 0;
static bool romLoaded = false;

// Per-side overscan crop, in source-frame pixels.  Real CRTs overscanned the
// edges off-screen, and every cartridge frames its picture differently, so the
// amount to trim on each side is user-adjustable (see the settings panel).
static uInt32 cropL = 0, cropR = 0, cropT = 0, cropB = 0;

// Cached controller types so input routing matches the auto-detected
// controllers, exactly as the libretro port does after a reset.
static Controller::Type leftController = Controller::Type::Joystick;
static Controller::Type rightController = Controller::Type::Joystick;

// Callback required by the reused FSNodeLIBRETRO::read(): the core asks the
// front end to hand over the raw cartridge bytes here (libretro.cxx defines
// the identical function for the libretro port).  Must have C++ linkage to
// match the `extern` declaration in FSNodeLIBRETRO.cxx.
uInt32 libretro_read_rom(void* data)
{
  std::memcpy(data, stella.getROM(), stella.getROMSize());
  return stella.getROMSize();
}

// ---------------------------------------------------------------------------
// Logical input actions.  These integer codes are the contract with the JS
// side (mirrored in web/stella.js); keep the two in sync.  Keeping the
// Event::Type enum on the C++ side means the front end only ever speaks in
// terms of abstract buttons.
// ---------------------------------------------------------------------------
enum StellaInputAction : int
{
  // Player 0 (left) joystick
  INPUT_P0_UP = 0,
  INPUT_P0_DOWN,
  INPUT_P0_LEFT,
  INPUT_P0_RIGHT,
  INPUT_P0_FIRE,
  // Player 1 (right) joystick
  INPUT_P1_UP,
  INPUT_P1_DOWN,
  INPUT_P1_LEFT,
  INPUT_P1_RIGHT,
  INPUT_P1_FIRE,
  // Console switches (momentary for the player; the *_TOGGLE switches flip
  // a two-position switch when pressed-then-released)
  INPUT_SELECT,
  INPUT_RESET,
  INPUT_COLOR_TOGGLE,
  INPUT_LEFT_DIFF_TOGGLE,
  INPUT_RIGHT_DIFF_TOGGLE,
  // Booster-grip / Genesis extra buttons
  INPUT_P0_FIRE5,
  INPUT_P0_FIRE9,
  INPUT_P1_FIRE5,
  INPUT_P1_FIRE9
};

// Map a logical action to a core Event::Type, taking controller type into
// account where the same physical direction means different things (e.g.
// driving / paddles).  For the common joystick case this is a direct map.
static Event::Type mapAction(int action)
{
  using enum Controller::Type;

  switch(action)
  {
    case INPUT_P0_FIRE:
      if(leftController == Driving)  return Event::LeftDrivingFire;
      if(leftController == Paddles)  return Event::LeftPaddleAFire;
      return Event::LeftJoystickFire;
    case INPUT_P1_FIRE:
      if(rightController == Driving) return Event::RightDrivingFire;
      if(rightController == Paddles) return Event::RightPaddleAFire;
      return Event::RightJoystickFire;

    case INPUT_P0_LEFT:
      if(leftController == Driving)  return Event::LeftDrivingCCW;
      return Event::LeftJoystickLeft;
    case INPUT_P0_RIGHT:
      if(leftController == Driving)  return Event::LeftDrivingCW;
      return Event::LeftJoystickRight;
    case INPUT_P0_UP:    return Event::LeftJoystickUp;
    case INPUT_P0_DOWN:  return Event::LeftJoystickDown;

    case INPUT_P1_LEFT:
      if(rightController == Driving) return Event::RightDrivingCCW;
      return Event::RightJoystickLeft;
    case INPUT_P1_RIGHT:
      if(rightController == Driving) return Event::RightDrivingCW;
      return Event::RightJoystickRight;
    case INPUT_P1_UP:    return Event::RightJoystickUp;
    case INPUT_P1_DOWN:  return Event::RightJoystickDown;

    case INPUT_SELECT:            return Event::ConsoleSelect;
    case INPUT_RESET:             return Event::ConsoleReset;
    case INPUT_COLOR_TOGGLE:      return Event::ConsoleColorToggle;
    case INPUT_LEFT_DIFF_TOGGLE:  return Event::ConsoleLeftDiffToggle;
    case INPUT_RIGHT_DIFF_TOGGLE: return Event::ConsoleRightDiffToggle;

    case INPUT_P0_FIRE5: return Event::LeftJoystickFire5;
    case INPUT_P0_FIRE9: return Event::LeftJoystickFire9;
    case INPUT_P1_FIRE5: return Event::RightJoystickFire5;
    case INPUT_P1_FIRE9: return Event::RightJoystickFire9;

    default:             return Event::NoType;
  }
}

// Convert the core's XRGB8888 surface (0x00RRGGBB in a uInt32) into the
// little-endian RGBA byte order a canvas ImageData expects (0xAABBGGRR as a
// uInt32).  Honours the source pitch and packs the visible region tightly.
static void convertFrame()
{
  const uInt32 fullWidth = stella.getVideoWidth();
  const uInt32 fullHeight = stella.getVideoHeight();
  // Clamp the crops so at least one pixel survives on each axis.
  const uInt32 cl = (cropL < fullWidth) ? cropL : 0;
  const uInt32 cr = (cl + cropR < fullWidth) ? cropR : 0;
  const uInt32 ct = (cropT < fullHeight) ? cropT : 0;
  const uInt32 cb = (ct + cropB < fullHeight) ? cropB : 0;
  const uInt32 width = fullWidth - cl - cr;
  const uInt32 height = fullHeight - ct - cb;
  const uInt32 pitch = stella.getVideoPitch() / 4;  // in pixels
  const auto* src = static_cast<const uInt32*>(stella.getVideoBuffer());

  frameWidth = width;
  frameHeight = height;
  if(!src) return;

  if(frameRGBA.size() < static_cast<size_t>(width) * height)
    frameRGBA.resize(static_cast<size_t>(width) * height);

  uInt32* dst = frameRGBA.data();
  for(uInt32 y = 0; y < height; ++y)
  {
    const uInt32* row = src + static_cast<size_t>(y + ct) * pitch + cl;
    for(uInt32 x = 0; x < width; ++x)
    {
      const uInt32 p = row[x];                    // 0x00RRGGBB
      const uInt32 r = (p >> 16) & 0xFF;
      const uInt32 g = (p >>  8) & 0xFF;
      const uInt32 b =  p        & 0xFF;
      *dst++ = 0xFF000000u | (b << 16) | (g << 8) | r;  // 0xAABBGGRR
    }
  }
}

extern "C" {

// Load a ROM image (raw cartridge bytes) and (re)create the console.
// Returns 1 on success, 0 on failure.
EMSCRIPTEN_KEEPALIVE
int stella_load_rom(const uInt8* data, int size)
{
  if(!data || size <= 0 ||
     static_cast<uInt32>(size) > stella.getROMMax())
    return 0;

  stella.destroy();
  stella.setROM("cartridge.bin", data, static_cast<size_t>(size));

  if(!stella.create(false))
    return 0;

  leftController = stella.getLeftControllerType();
  rightController = stella.getRightControllerType();

  frameRGBA.assign(static_cast<size_t>(stella.getVideoWidthMax()) *
                   stella.getVideoHeightMax(), 0xFF000000u);
  romLoaded = true;
  return 1;
}

// Advance the emulator by exactly one frame, then convert the produced video
// (if any).  Audio is left in the core's buffer for stella_get_audio_*.
EMSCRIPTEN_KEEPALIVE
void stella_run_frame()
{
  if(!romLoaded) return;

  // No worker thread in the browser build: fire any due timers (e.g. the
  // startup hold-event clear) here, once per frame.
  stella.osystem().timer().serviceTimers();

  stella.runFrame();
  if(stella.getVideoReady())
    convertFrame();
}

// Hard reset (equivalent to power cycle of the current cartridge).
EMSCRIPTEN_KEEPALIVE
void stella_reset() { stella.reset(); }

// --- Video --------------------------------------------------------------
EMSCRIPTEN_KEEPALIVE int stella_video_ready() { return stella.getVideoReady() ? 1 : 0; }
EMSCRIPTEN_KEEPALIVE const uInt8* stella_frame_buffer() {
  return reinterpret_cast<const uInt8*>(frameRGBA.data());
}
EMSCRIPTEN_KEEPALIVE int stella_frame_width()  { return static_cast<int>(frameWidth); }
EMSCRIPTEN_KEEPALIVE int stella_frame_height() { return static_cast<int>(frameHeight); }
// Display aspect ratio (width:height) accounting for the 2600's non-square
// pixels; the canvas should be stretched to this ratio.
EMSCRIPTEN_KEEPALIVE double stella_aspect() {
  double a = stella.getVideoAspect();
  const uInt32 fullW = stella.getVideoWidth(), fullH = stella.getVideoHeight();
  if(frameWidth > 0 && frameHeight > 0 && fullW > 0 && fullH > 0)
    a *= (static_cast<double>(frameWidth) / fullW) *
         (static_cast<double>(fullH) / frameHeight);
  return a;
}
EMSCRIPTEN_KEEPALIVE double stella_fps()    { return stella.getVideoRate(); }
EMSCRIPTEN_KEEPALIVE int stella_is_ntsc()   { return stella.getVideoNTSC() ? 1 : 0; }

// --- Audio --------------------------------------------------------------
// Interleaved 16-bit stereo (L,R) samples; count is the number of stereo
// sample-frames available after the most recent stella_run_frame().
EMSCRIPTEN_KEEPALIVE const Int16* stella_audio_buffer() { return stella.getAudioBuffer(); }
EMSCRIPTEN_KEEPALIVE int stella_audio_samples() { return static_cast<int>(stella.getAudioSize()); }
EMSCRIPTEN_KEEPALIVE double stella_sample_rate() { return stella.getAudioRate(); }

// --- Input --------------------------------------------------------------
// action: one of the StellaInputAction codes; value: 1 = pressed, 0 = released
// (analog actions are not routed through here).
EMSCRIPTEN_KEEPALIVE
void stella_set_input(int action, int value)
{
  const Event::Type type = mapAction(action);
  if(type != Event::NoType)
    stella.setInputEvent(type, value);
}

// Analog paddle position.  paddle: 0..3 (P0 A/B, P1 A/B); value: -32768..32767
EMSCRIPTEN_KEEPALIVE
void stella_set_paddle(int paddle, int value)
{
  switch(paddle)
  {
    case 0: stella.setInputEvent(Event::LeftPaddleAAnalog, value);  break;
    case 1: stella.setInputEvent(Event::LeftPaddleBAnalog, value);  break;
    case 2: stella.setInputEvent(Event::RightPaddleAAnalog, value); break;
    case 3: stella.setInputEvent(Event::RightPaddleBAnalog, value); break;
    default: break;
  }
}

// --- Configuration ------------------------------------------------------
// 0=auto 1=ntsc 2=pal 3=secam 4=ntsc50 5=pal60 6=secam60 (requires reload)
EMSCRIPTEN_KEEPALIVE void stella_set_console_format(int mode) { stella.setConsoleFormat(mode); }
// 0=byrom 1=mono 2=stereo
EMSCRIPTEN_KEEPALIVE void stella_set_stereo(int mode) { stella.setAudioStereo(mode); }
// NTSCFilter::Preset: 0=off 1=composite 2=svideo 3=rgb 4=bad
EMSCRIPTEN_KEEPALIVE void stella_set_filter(int preset) {
  stella.setVideoFilter(static_cast<NTSCFilter::Preset>(preset));
}
// 0=byrom 1=never 2=always
EMSCRIPTEN_KEEPALIVE void stella_set_phosphor(int mode, int blend) {
  stella.setVideoPhosphor(mode, blend);
}
// Crop the overscan border per side (source-frame pixels) so games fill the
// frame "as seen on TV"; amounts are user-adjustable since each cartridge
// frames its picture differently.
EMSCRIPTEN_KEEPALIVE
void stella_set_crop(int left, int right, int top, int bottom) {
  cropL = left   > 0 ? static_cast<uInt32>(left)   : 0;
  cropR = right  > 0 ? static_cast<uInt32>(right)  : 0;
  cropT = top    > 0 ? static_cast<uInt32>(top)    : 0;
  cropB = bottom > 0 ? static_cast<uInt32>(bottom) : 0;
}

// --- Controller info ----------------------------------------------------
// The loaded cartridge's MD5 (32 hex chars), or "" if none.  A stable per-ROM
// identity the front end can key persistent settings (e.g. crop) on.
EMSCRIPTEN_KEEPALIVE
const char* stella_rom_md5()
{
  static std::string md5;
  md5 = romLoaded
      ? string{stella.osystem().console().properties().get(PropType::Cart_MD5)}
      : string{};
  return md5.c_str();
}

// Whether either port has a paddle controller, so the front end knows to
// drive the paddle from pointer (trackpad/mouse) motion instead of the
// keyboard.  1 = paddles present.
EMSCRIPTEN_KEEPALIVE
int stella_uses_paddles()
{
  return (leftController == Controller::Type::Paddles ||
          rightController == Controller::Type::Paddles) ? 1 : 0;
}

// Override the controller type(s) and rebuild the console (resets the game).
// Accepts Stella property strings, e.g. "JOYSTICK", "PADDLES", "DRIVING".
// Empty string leaves auto-detection in place for that port.
EMSCRIPTEN_KEEPALIVE
void stella_force_controllers(const char* left, const char* right)
{
  if(!romLoaded) return;

  if(left  && *left)  stella.osystem().settings().setValue("lc", left);
  if(right && *right) stella.osystem().settings().setValue("rc", right);

  const FSNode rom("cartridge.bin");
  if(stella.osystem().createConsole(rom) != EmptyString) return;

  leftController = stella.getLeftControllerType();
  rightController = stella.getRightControllerType();
}

// --- Debug / verification readbacks -------------------------------------
// Read a digital controller pin (joystick directions + fire) straight from
// the emulated hardware, so input plumbing can be asserted in tests.
//   port: 0 = left/P1, 1 = right/P2
//   idx : 0=Up(One) 1=Down(Two) 2=Left(Three) 3=Right(Four) 4=Fire(Six)
// Returns 1 = high (released), 0 = low (pressed), -1 = invalid.
EMSCRIPTEN_KEEPALIVE
int stella_debug_pin(int port, int idx)
{
  if(!romLoaded || idx < 0 || idx > 4) return -1;

  using DP = Controller::DigitalPin;
  static const DP pins[5] = { DP::One, DP::Two, DP::Three, DP::Four, DP::Six };

  Controller& c = (port == 0) ? stella.osystem().console().leftController()
                              : stella.osystem().console().rightController();
  return c.read(pins[idx]) ? 1 : 0;
}

// Read a paddle's analog resistance (proportional to dial position), so paddle
// motion can be asserted in tests.
//   paddle: 0=left A, 1=left B, 2=right A, 3=right B
EMSCRIPTEN_KEEPALIVE
uInt32 stella_debug_paddle(int paddle)
{
  if(!romLoaded || paddle < 0 || paddle > 3) return 0;

  Controller& c = (paddle < 2) ? stella.osystem().console().leftController()
                               : stella.osystem().console().rightController();
  // Paddle A is wired to analog pin Nine, paddle B to pin Five.
  const Controller::AnalogPin pin =
      (paddle % 2 == 0) ? Controller::AnalogPin::Nine
                        : Controller::AnalogPin::Five;
  return c.read(pin).resistance;
}

// Read the console switch register SWCHB (0x0282).  Bit 0 = Reset (0 when
// pressed), bit 1 = Select (0 when pressed), bit 3 = Color/B-W, bits 6/7 =
// left/right difficulty.  Used to assert the console switches reach hardware.
EMSCRIPTEN_KEEPALIVE
int stella_debug_swchb()
{
  if(!romLoaded) return -1;
  return stella.osystem().console().system().peek(0x0282);
}

} // extern "C"
