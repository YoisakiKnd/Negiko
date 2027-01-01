#!/usr/bin/env bash
# Outputs go to app/.nsh/out/<target>/. For an installable iOS device build,
# set IOS_SIGN_IDENTITY and IOS_PROFILE (path to the provisioning profile).
set -euo pipefail

die() { echo "package-mobile: $*" >&2; exit 1; }
usage() {
  echo "Usage: $0 {macos|web|tui|ios|ios-sim|ios-simulator|android|android-aab}" >&2
  exit 2
}

[[ $# == 1 ]] || usage
target=$1
if [[ $target == ios-sim ]]; then target=ios-simulator; fi
args=(--icon assets/icon.png --out ".nsh/out/$target")
case "$target" in
  tui) args=(--out ".nsh/out/$target") ;;
  macos)
    [[ $(uname -s) == Darwin ]] || die "macOS packaging requires a Mac."
    args+=(--sign -)
    ;;
  web)
    # Apple's default clang lacks the WebAssembly backend.
    if [[ $(uname -s) == Darwin ]] && command -v brew >/dev/null; then
      llvm=$(brew --prefix llvm)
      export PATH="$llvm/bin:$PATH"
    fi
    command -v llvm-ar >/dev/null && command -v clang >/dev/null || die "Install LLVM (clang and llvm-ar) for WebAssembly."
    command -v wasm-bindgen >/dev/null || die "Install wasm-bindgen-cli matching app/ext/negiko-native/Cargo.lock."
    ;;
  ios|ios-simulator)
    sdk=iphoneos
    if [[ $target == ios-simulator ]]; then sdk=iphonesimulator; fi
    xcodebuild -version >/dev/null 2>&1 && xcrun --sdk "$sdk" --show-sdk-path >/dev/null 2>&1 ||
      die "Install full Xcode with the $sdk SDK and select it with xcode-select (or DEVELOPER_DIR)."
    if [[ $target == ios && -n ${IOS_SIGN_IDENTITY:-}${IOS_PROFILE:-} ]]; then
      [[ -n ${IOS_SIGN_IDENTITY:-} && -f ${IOS_PROFILE:-} ]] || die "Set both IOS_SIGN_IDENTITY and IOS_PROFILE (an existing .mobileprovision file)."
      profile=$IOS_PROFILE
      if [[ $profile != /* ]]; then profile="$PWD/$profile"; fi
      args+=(--sign "$IOS_SIGN_IDENTITY" --profile "$profile")
    fi
    ;;
  android|android-aab)
    export ANDROID_HOME="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
    [[ -d $ANDROID_HOME ]] || die "Install the Android SDK and set ANDROID_HOME or ANDROID_SDK_ROOT."
    [[ -d $ANDROID_HOME/build-tools && -d $ANDROID_HOME/platforms ]] || die "Install Android SDK build-tools and platforms;android-35 with sdkmanager."
    if [[ -n ${ANDROID_NDK_HOME:-} ]]; then
      [[ -d $ANDROID_NDK_HOME/toolchains/llvm ]] || die "ANDROID_NDK_HOME must point to an installed Android NDK."
    else
      compgen -G "$ANDROID_HOME/ndk/*/toolchains/llvm" >/dev/null || die "Install a side-by-side Android NDK or set ANDROID_NDK_HOME."
    fi
    command -v javac >/dev/null || die "Install a JDK and put javac on PATH."
    format=apk
    if [[ $target == android-aab ]]; then format=aab; fi
    target=android
    ANDROID_ABI="${ANDROID_ABI:-arm64-v8a}"
    args+=(--format "$format" --abi "$ANDROID_ABI")
    ;;
  *) usage ;;
esac

command -v nsh >/dev/null || die "Install NSH 0.10.1 and put nsh on PATH."
cd "$(dirname "$0")/../app"
exec nsh package --target "$target" "${args[@]}"
