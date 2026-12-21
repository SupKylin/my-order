"""订单采购接口按必填日期拉取示例：环境变量 ORDER_API_BASE / ORDER_API_KEY；pip install requests。"""
import json
import os
import argparse
from datetime import date
from pathlib import Path

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry


def main():
    parser = argparse.ArgumentParser(description="按出单日期一次拉取全部匹配明细")
    parser.add_argument("--start-date", required=True)
    parser.add_argument("--end-date", required=True)
    args = parser.parse_args()
    start, end = date.fromisoformat(args.start_date), date.fromisoformat(args.end_date)
    if start > end or start.isoformat() != args.start_date or end.isoformat() != args.end_date:
        parser.error("日期需为YYYY-MM-DD，开始日期不得晚于结束日期")
    base = os.environ["ORDER_API_BASE"].rstrip("/")
    api_key = os.environ["ORDER_API_KEY"]
    output = Path("orders.jsonl")
    temporary = Path("orders.jsonl.partial")
    with requests.Session() as session:
        session.headers.update({"X-API-Key": api_key})
        retry = Retry(total=3, backoff_factor=1,
                      status_forcelist=[429, 500, 502, 503, 504],
                      allowed_methods=frozenset(["GET"]),
                      respect_retry_after_header=True)
        session.mount("https://", HTTPAdapter(max_retries=retry))
        session.mount("http://", HTTPAdapter(max_retries=retry))
        response = session.get(base + "/api/integration/orders",
                               params={"startDate": args.start_date, "endDate": args.end_date},
                               timeout=(10, 300), allow_redirects=False)
        if 300 <= response.status_code < 400:
            raise RuntimeError("业务地址发生重定向，请确认最终地址后重新配置")
        response.raise_for_status()
        result = response.json()
        rows = result["rows"]
        if not isinstance(rows, list) or len(rows) != result["total"]:
            raise ValueError("返回结构或明细数量异常，请重试核对")
        count = len(rows)
        with temporary.open("w", encoding="utf-8") as file:
            for row in rows:
                if row.get("id") is None:
                    raise ValueError("订单明细缺少id")
                file.write(json.dumps(row, ensure_ascii=False) + "\n")
        os.replace(temporary, output)
    print(f"拉取完成：{count}条响应记录，已保存 {output}；接收系统按明细id幂等入库。")


if __name__ == "__main__":
    main()
