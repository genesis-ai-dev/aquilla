# The phone's audio, as a local Expo module (see ../expo-module.config.json). Found by Expo autolinking, which looks
# for a .podspec in this folder; there is no package.json here, so the details are written out.
Pod::Spec.new do |s|
  s.name           = 'AquillaAudio'
  s.version        = '1.0.0'
  s.summary        = 'Aquilla phone audio: recording, playback, peaks, uploads and the waveform and film views'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'Frontier R&D'
  s.homepage       = 'https://aquilla.app'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'AVFoundation', 'AudioToolbox', 'UniformTypeIdentifiers'
  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
