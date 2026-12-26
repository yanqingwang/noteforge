/* 空实现：唯一作用是给 hvigor 一个「构建产物」，从而把 IMPORTED 的
   libnf_ohos.so 一起收进 HAP。真正的逻辑全部在 Rust 里。 */
int nf_ohos_stub(void) {
    return 0;
}
