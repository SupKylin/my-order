// 只保留错误码和已知参数名，不输出平台原始正文、订单信息或凭据。
export function apiErrorDetails(body, secrets = []) {
  const rows = Array.isArray(body?.error) ? body.error : body?.errors?.error || body?.errors;
  if (!Array.isArray(rows)) return '';
  return [
    ...new Set(
      rows
        .slice(0, 5)
        .map((row) => {
          const code = row?.code;
          if (
            typeof code !== 'string' ||
            !/^[A-Za-z][A-Za-z0-9_.-]{0,119}$/.test(code) ||
            secrets.some((s) => s && code.includes(s))
          )
            return '';
          const field = [
            'Authorization',
            'status',
            'cursor',
            'nextCursor',
            'limit',
            'offset',
            'createdStartDate',
            'createdEndDate',
            'shipNodeType',
            'sortBy',
            'sortOrder',
            'WM_MARKET',
            'WM_GLOBAL_VERSION',
          ].includes(row.field)
            ? ` [${row.field}]`
            : '';
          return code + field;
        })
        .filter(Boolean),
    ),
  ].join('；');
}
