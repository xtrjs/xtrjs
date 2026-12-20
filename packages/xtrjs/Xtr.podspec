# XTR pod for CocoaPods: React Native autolinking links it (it sits at the package root), with no
# lines in the Podfile. Its sources are fixed (JSI installer, registry ABI, the «Xtr» C++ TurboModule
# that XtrInstaller.mm registers, the files of persisted stores, and XtrLink.m); the app's code
# (libxtr_app.a) is written by the build phase before compiling, and XtrLink.m links it.
require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name         = 'Xtr'
  s.version      = package['version']
  s.summary      = 'Native (Rust) versions of the *.xtr.ts files of a React Native app, installed in global.__xtr through JSI'
  s.homepage     = 'https://github.com/xtrjs/xtrjs'
  s.license      = { :type => 'MIT', :file => 'LICENSE' }
  s.authors      = 'Juan Paternina'
  # min_ios_version_supported comes from React Native's Podfile scripts (it does not exist under `pod ipc spec`,
  # which SwiftPM autolinking uses to read this file).
  s.platforms    = { :ios => (respond_to?(:min_ios_version_supported, true) ? min_ios_version_supported : '15.1') }
  s.source       = { :path => '.' }

  # The C++ installer, the ABI and the TurboModule are shared with Android (cpp/). cpp/stub/ (the Rust-free stub)
  # is not compiled here: it would define xtr_registry and shadow the app's one.
  s.source_files         = 'ios/*.{h,m,mm}', 'cpp/*.{h,cpp}'
  s.private_header_files = 'cpp/*.h'
  s.preserve_paths       = 'cpp/stub/*', 'ios/*.sh'

  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_ENABLE_MODULES' => 'YES',
    # The phase reads the app's *.xtr.ts files and writes the lib: outside Xcode's script sandbox.
    'ENABLE_USER_SCRIPT_SANDBOXING' => 'NO',
  }

  # Compiles the *.xtr.ts files for this build's SDK and architectures (Release) or writes a Rust-free
  # stub (Debug). Runs on every build (cargo does not recompile if nothing changed).
  s.script_phase = {
    :name => '[XTR] Compile *.xtr.ts to native code',
    :script => 'bash "${PODS_TARGET_SRCROOT}/ios/xtr-build-phase.sh"',
    :execution_position => :before_compile,
    :always_out_of_date => '1',
  }

  s.dependency 'React-Core'
  if respond_to?(:install_modules_dependencies, true)
    install_modules_dependencies(s)
  end
end
