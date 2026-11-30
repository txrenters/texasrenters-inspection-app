Pod::Spec.new do |s|
  s.name           = 'BackgroundUpload'
  s.version        = '1.0.0'
  s.summary        = 'Uploads the operating system carries on with after the app leaves the screen.'
  s.description    = 'One background URLSession with a fixed identifier, so recordings and photographs keep going while the app is suspended or closed by the system, and their answers survive a relaunch.'
  s.license        = 'UNLICENSED'
  s.author         = 'TexasRenters'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '15.1'
  }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  s.source_files = "**/*.{h,m,swift}"
end
