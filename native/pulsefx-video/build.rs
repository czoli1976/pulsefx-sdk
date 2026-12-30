fn main() {
    println!("cargo:rerun-if-changed=src/apple_vision.m");
    println!("cargo:rerun-if-changed=src/apple_metal.m");

    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let is_apple = target_os == "ios" || target_os == "macos";
    let vision_enabled = std::env::var_os("CARGO_FEATURE_APPLE_VISION").is_some();

    if is_apple {
        cc::Build::new()
            .file("src/apple_metal.m")
            .flag("-fobjc-arc")
            .flag("-O3")
            .compile("pulsefx_apple_metal");

        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=CoreVideo");
        println!("cargo:rustc-link-lib=framework=Metal");
    }

    if is_apple && vision_enabled {
        cc::Build::new()
            .file("src/apple_vision.m")
            .flag("-fobjc-arc")
            .flag("-O3")
            .compile("pulsefx_apple_vision");

        println!("cargo:rustc-link-lib=framework=Vision");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=Accelerate");
        println!("cargo:rustc-link-lib=framework=VideoToolbox");
    }
}
