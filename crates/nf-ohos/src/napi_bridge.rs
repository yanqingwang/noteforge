//! NAPI 导出层：只负责「取两个字符串 → 调 dispatch → 回传字符串」。
//!
//! 业务逻辑全在 [`crate::dispatch`]，这样这个文件几乎是模板代码，
//! 出错面很小。ArkTS 侧用法：
//!
//! ```ts
//! import native from "libnf_ohos.so";
//! const json = native.dispatch("search", JSON.stringify({ query: "周报" }));
//! ```

#![cfg(feature = "napi")]

use std::ffi::{c_char, c_void, CStr, CString};

/// 鸿蒙的 `libace_napi.z.so` 不会随 libc 默认链入，必须显式声明。
#[link(name = "ace_napi.z")]
extern "C" {}

type NapiEnv = *mut c_void;
type NapiValue = *mut c_void;

#[repr(C)]
struct NapiPropertyDescriptor {
    utf8name: *const c_char,
    name: NapiValue,
    method: Option<unsafe extern "C" fn(NapiEnv, NapiValue) -> NapiValue>,
    getter: Option<unsafe extern "C" fn(NapiEnv, NapiValue) -> NapiValue>,
    setter: Option<unsafe extern "C" fn(NapiEnv, NapiValue) -> NapiValue>,
    value: NapiValue,
    attributes: usize,
    data: *mut c_void,
}

#[repr(C)]
struct NapiModule {
    nm_version: i32,
    nm_flags: u32,
    nm_filename: *const c_char,
    nm_register_func: Option<unsafe extern "C" fn(NapiEnv, NapiValue) -> NapiValue>,
    nm_modname: *const c_char,
    nm_priv: *mut c_void,
    reserved: [*mut c_void; 4],
}

// 模块描述符只在动态库加载时被 napi_module_register 读取一次，之后不可变；
// 裸指针字段让它默认不满足 Sync，这里显式声明安全。
unsafe impl Sync for NapiModule {}

extern "C" {
    fn napi_get_value_string_utf8(
        env: NapiEnv,
        value: NapiValue,
        buf: *mut c_char,
        bufsize: usize,
        result: *mut usize,
    ) -> i32;
    fn napi_create_string_utf8(
        env: NapiEnv,
        str_: *const c_char,
        length: usize,
        result: *mut NapiValue,
    ) -> i32;
    fn napi_create_function(
        env: NapiEnv,
        utf8name: *const c_char,
        length: usize,
        cb: Option<unsafe extern "C" fn(NapiEnv, NapiValue) -> NapiValue>,
        data: *mut c_void,
        result: *mut NapiValue,
    ) -> i32;
    fn napi_define_properties(
        env: NapiEnv,
        object: NapiValue,
        property_count: usize,
        properties: *const NapiPropertyDescriptor,
    ) -> i32;
    fn napi_throw_error(env: NapiEnv, code: *const c_char, msg: *const c_char) -> i32;
}

const NAPI_VERSION: i32 = 8;
const NAPI_DEFAULT: usize = 0;

unsafe fn read_string(env: NapiEnv, value: NapiValue) -> String {
    let mut len = 0usize;
    if napi_get_value_string_utf8(env, value, std::ptr::null_mut(), 0, &mut len) != 0 {
        return String::new();
    }
    let mut buf = vec![0u8; len + 1];
    let mut written = 0usize;
    napi_get_value_string_utf8(env, value, buf.as_mut_ptr() as *mut c_char, buf.len(), &mut written);
    String::from_utf8_lossy(&buf[..written]).to_string()
}

unsafe fn make_string(env: NapiEnv, s: &str) -> NapiValue {
    let c = CString::new(s).unwrap_or_default();
    let mut out: NapiValue = std::ptr::null_mut();
    napi_create_string_utf8(env, c.as_ptr(), c.as_bytes().len(), &mut out);
    out
}

unsafe fn throw(env: NapiEnv, msg: &str) -> NapiValue {
    let c = CString::new(msg).unwrap_or_default();
    napi_throw_error(env, std::ptr::null(), c.as_ptr());
    std::ptr::null_mut()
}

/// `nf_ohos.dispatch(method, argsJson)` —— 唯一导出方法。
unsafe extern "C" fn js_dispatch(env: NapiEnv, info: NapiValue) -> NapiValue {
    // info 的参数读取走同一套 napi_get_named_property 太重，这里约定
    // ArkTS 侧统一传「一个 JSON 对象」，用 JSON.parse 之前先取字符串。
    let args = crate::napi_bridge::get_args(env, info);
    match args {
        Ok((method, payload)) => match crate::dispatch(&method, &payload) {
            Ok(out) => make_string(env, &out),
            Err(e) => throw(env, &e),
        },
        Err(e) => throw(env, &e),
    }
}

extern "C" {
    fn napi_get_cb_info(
        env: NapiEnv,
        cbinfo: NapiValue,
        argc: *mut usize,
        argv: *mut NapiValue,
        this_arg: *mut NapiValue,
        data: *mut *mut c_void,
    ) -> i32;
}

/// 从回调参数里取 `(method, argsJson)`。
fn get_args(env: NapiEnv, info: NapiValue) -> Result<(String, String), String> {
    let mut argc = 2usize;
    let mut argv: [NapiValue; 2] = [std::ptr::null_mut(); 2];
    let rc = unsafe {
        napi_get_cb_info(env, info, &mut argc, argv.as_mut_ptr(), std::ptr::null_mut(), std::ptr::null_mut())
    };
    if rc != 0 {
        return Err("napi_get_cb_info 失败".into());
    }
    if argc < 1 {
        return Err("dispatch 需要至少 1 个参数".into());
    }
    let method = unsafe { read_string(env, argv[0]) };
    let payload = if argc >= 2 { unsafe { read_string(env, argv[1]) } } else { String::new() };
    Ok((method, payload))
}

unsafe extern "C" fn register(env: NapiEnv, exports: NapiValue) -> NapiValue {
    let name = c"dispatch";
    let mut fn_value: NapiValue = std::ptr::null_mut();
    napi_create_function(env, name.as_ptr(), 0, Some(js_dispatch), std::ptr::null_mut(), &mut fn_value);
    let prop = NapiPropertyDescriptor {
        utf8name: name.as_ptr(),
        name: std::ptr::null_mut(),
        method: None,
        getter: None,
        setter: None,
        value: fn_value,
        attributes: NAPI_DEFAULT,
        data: std::ptr::null_mut(),
    };
    napi_define_properties(env, exports, 1, &prop);
    exports
}

static MODULE_NAME: &CStr = c"nf_ohos";
static MODULE: NapiModule = NapiModule {
    nm_version: NAPI_VERSION,
    nm_flags: 0,
    nm_filename: c"nf_ohos.node".as_ptr(),
    nm_register_func: Some(register),
    nm_modname: c"nf_ohos".as_ptr(),
    nm_priv: std::ptr::null_mut(),
    reserved: [std::ptr::null_mut(); 4],
};

extern "C" {
    fn napi_module_register(module: *const NapiModule);
}

#[used]
#[cfg_attr(target_os = "linux", link_section = ".init_array")]
static INIT: extern "C" fn() = init_module;

extern "C" fn init_module() {
    let _ = MODULE_NAME;
    unsafe { napi_module_register(&MODULE) };
}
