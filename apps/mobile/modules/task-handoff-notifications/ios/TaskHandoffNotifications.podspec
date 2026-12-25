Pod::Spec.new do |spec|
  spec.name = 'TaskHandoffNotifications'
  spec.version = '0.0.1'
  spec.summary = 'TaskHandoff notification registration and presentation'
  spec.homepage = 'https://taskhandoff.dev'
  spec.author = 'TaskHandoff'
  spec.license = { :type => 'Apache-2.0' }
  spec.platforms = { :ios => '16.4' }
  spec.source = { :path => '.' }
  spec.static_framework = true
  spec.dependency 'ExpoModulesCore'
  spec.source_files = '*.swift'
  spec.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
