# Rust 核心在 hvigor 之外交叉编译（scripts/build.sh），这里只把预编译的
# libnf_ohos.so 交给打包器。不写 add_library，避免 CMake 参与编译。
cmake_minimum_required(VERSION 3.5.0)
project(noteforge_native)

set(NF_SO ${CMAKE_CURRENT_SOURCE_DIR}/libs/${OHOS_ARCH}/libnf_ohos.so)
if(NOT EXISTS ${NF_SO})
  message(FATAL_ERROR "缺少预编译 Rust 库: ${NF_SO}（先跑 ohos/scripts/build.sh）")
endif()

# 关键：必须有一个构建目标引用这个 .so，hvigor 才会把它打进 HAP。
# 不写 add_library 时 CMake 只完成「存在性检查」，PackageHap 阶段会把
# libs/ 下的 .so 当普通资源丢掉 —— 表现为 JS 侧 `native` 是 undefined。
add_library(nf_ohos SHARED IMPORTED)
set_target_properties(nf_ohos PROPERTIES IMPORTED_LOCATION ${NF_SO})

# 一个极小的 stub 库：hvigor 只收集「被构建目标链接」的 IMPORTED 库，
# stub 本身不需要任何符号。
add_library(nf_ohos_stub SHARED nf_ohos_stub.c)
target_link_libraries(nf_ohos_stub PUBLIC nf_ohos)
