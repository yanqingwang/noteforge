/**
 * nf-ohos 的 NAPI 导出声明。
 * dispatch(method, argsJson) → 返回 JSON 字符串；出错时抛异常（由 napi_throw_error 产生）。
 */
export const dispatch: (method: string, argsJson: string) => string;
