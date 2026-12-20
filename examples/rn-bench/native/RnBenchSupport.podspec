# Local rn-bench pod with what is specific to the benchmark (not to XTR): global.__xtrOut, which writes to stdout
# to read the result on a real iPhone with `devicectl … --console`. XTR lives in the Xtr pod (../.xtr).
Pod::Spec.new do |s|
  s.name         = 'RnBenchSupport'
  s.version      = '0.0.1'
  s.summary      = 'Native utilities for the rn-bench benchmark'
  s.homepage     = 'https://github.com/xtrjs/xtrjs'
  s.license      = { :type => 'UNLICENSED' }
  s.authors      = 'XTR contributors'
  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :path => '.' }

  s.source_files        = 'ios/*.{h,mm}'
  s.public_header_files = 'ios/RnBenchFactoryDelegate.h'

  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'DEFINES_MODULE' => 'YES',
  }

  s.dependency 'React-RCTAppDelegate'
  install_modules_dependencies(s)
end
