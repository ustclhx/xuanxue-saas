<!-- 由 pnpm growth:provision --apply 生成，请勿手工修改；见 docs/runbooks/growth-provision.md。 -->
# xuanxue-saas 增长数据源

生成时间：2026-12-04T09:24:12.147Z；模板版本：0.14.0

## production

站点：`https://arcanumber.com`

| 数据源 | 标识 |
|---|---|
| 管理员 MCP | `端点` → `https://arcanumber.com/api/admin/mcp`<br>`钥匙串` → `growth-admin-mcp-xuanxue-saas` |
| Plausible | `实例` → `https://stats.ganjiday.com`<br>`ganjiday.com` → `ganjiday.com`<br>`arcanumber.com` → `arcanumber.com` |
| pvuv | `ganjiday.com` → `jphDLWjj`<br>`arcanumber.com` → `9WXDSwET`<br>`钥匙串` → `pvuv-provision-token` |
| Google Search Console | `资源` → `sc-domain:ganjiday.com, sc-domain:arcanumber.com`<br>`站点地图` → `https://ganjiday.com/sitemap.xml, https://arcanumber.com/sitemap.xml`<br>`钥匙串` → `growth-google-refresh-token` |
| Bing Webmaster | `站点` → `https://ganjiday.com/, https://arcanumber.com/`<br>`钥匙串` → `bing-webmaster-api-key` |

## 步骤状态

| 步骤 | 状态 |
|---|---|
| admin-token | 已就绪 |
| plausible | 已执行 |
| cloudflare-dns | 已就绪 |
| gsc | 已就绪 |
| bing | 已就绪 |
| indexnow | 不适用 |
| pvuv | 已就绪 |

## 机器可读

增长官按下面的 JSON 取数；内容只有标识，不含密钥。

<!-- growth-sources:json -->
```json
{
  "project": "xuanxue-saas",
  "generatedAt": "2026-12-04T09:24:12.147Z",
  "template": "0.14.0",
  "environments": {
    "production": {
      "appUrl": "https://arcanumber.com",
      "adminMcp": {
        "endpoint": "https://arcanumber.com/api/admin/mcp",
        "keychain": "growth-admin-mcp-xuanxue-saas",
        "scopes": [
          "admin:read"
        ]
      },
      "plausible": {
        "host": "https://stats.ganjiday.com",
        "sites": {
          "ganjiday.com": "ganjiday.com",
          "arcanumber.com": "arcanumber.com"
        }
      },
      "gsc": {
        "resources": [
          "sc-domain:ganjiday.com",
          "sc-domain:arcanumber.com"
        ],
        "sitemaps": [
          "https://ganjiday.com/sitemap.xml",
          "https://arcanumber.com/sitemap.xml"
        ],
        "keychain": "growth-google-refresh-token"
      },
      "bing": {
        "sites": [
          "https://ganjiday.com/",
          "https://arcanumber.com/"
        ],
        "keychain": "bing-webmaster-api-key"
      },
      "pvuv": {
        "sites": {
          "ganjiday.com": "jphDLWjj",
          "arcanumber.com": "9WXDSwET"
        },
        "keychain": "pvuv-provision-token"
      }
    }
  },
  "steps": {
    "admin-token": "ok",
    "plausible": "done",
    "cloudflare-dns": "ok",
    "gsc": "ok",
    "bing": "ok",
    "indexnow": "n/a",
    "pvuv": "ok"
  }
}
```
<!-- /growth-sources:json -->
