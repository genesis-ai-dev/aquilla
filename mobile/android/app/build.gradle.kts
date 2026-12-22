plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("com.margelo.nitroui")
}

android {
  namespace = "com.frontierrnd.aquilla"
  compileSdk = 36
  ndkVersion = "29.0.14206865"
  defaultConfig {
    applicationId = "com.frontierrnd.aquilla"
    minSdk = 26
    targetSdk = 36
    // Test builds pass -PaquillaVersionCode=<yyDDDHHmm> (and -PaquillaVersionName) so each build is newer than the
    // last and the app's Update row can tell (see _scratch-keep/phone-test/README.md, Rebuild)
    versionCode = (project.findProperty("aquillaVersionCode") as String?)?.toInt() ?: 1
    versionName = (project.findProperty("aquillaVersionName") as String?) ?: "1.0"
  }
  signingConfigs {
    getByName("debug") {
      storeFile = file("debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
  }
  buildTypes {
    getByName("debug") {
      signingConfig = signingConfigs.getByName("debug")
    }
    getByName("release") {
      isMinifyEnabled = true
      isShrinkResources = true
      proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
      // Caution! In production, you need to generate your own keystore file.
      // See https://developer.android.com/studio/publish/app-signing.
      signingConfig = signingConfigs.getByName("debug")
    }
  }
}

dependencies {
  val runtime = project(":runtime")
  implementation(runtime)
}
