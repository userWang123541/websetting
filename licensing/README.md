# 轻阅兑换码授权

用户拿到安装包后输入兑换码才能进入应用。每枚码最多绑定两台电脑。首次兑换需要联网；之后本地凭证可离线使用七天，联网时会自动续期。停用或解绑会在设备下次续期时生效。

## 卖家操作

打开 `https://license.wereadwork.site/admin`，输入管理口令即可创建、查看、停用兑换码和解绑设备。创建时须填写唯一名称，名称就是 ID，例如 `BOOK_001`。名称为 3–32 位，以字母开头，可用字母、数字和下划线；不区分大小写，停用后也不能复用。管理口令是 `%APPDATA%\轻阅授权\secrets.json` 中的 `adminToken`；页面不会保存口令。页面会在当前浏览器保留最近一枚明文兑换码，便于创建请求超时后重试；它不会从云端恢复，请及时复制并备份。

也可以在项目根目录用命令行操作：

```powershell
node licensing/admin.mjs create BOOK_001
node licensing/admin.mjs list
node licensing/admin.mjs revoke <兑换码编号>
node licensing/admin.mjs unbind <兑换码编号> <设备编号>
```

`create` 返回名称和兑换码；只把兑换码发给买家，自己保留名称。`list` 能看到每枚码绑定的设备编号。网络超时后不要重新执行 `create`，先用报错中的名称执行 `node licensing/admin.mjs retry <名称>`，它会重发同一枚码的创建请求。

管理密钥和授权签名私钥保存在 `%APPDATA%\轻阅授权\secrets.json`，创建过的明文兑换码保存在同目录的 `outbox`。两者都不在项目仓库里。请把整个目录备份到只有你能访问的安全位置；丢失私钥会使现有客户端的授权验证无法正常继续，泄露管理密钥则可能被他人发码、停用或解绑。

云端配置见 [`wrangler.jsonc`](../wrangler.jsonc)，数据库表定义见 [`schema.sql`](./schema.sql)，服务源码见 [`worker.mjs`](./worker.mjs)。部署使用 `npx wrangler deploy`。服务地址是 `https://license.wereadwork.site`。

## 发布前

`npm run typecheck` 和 `npm run build` 用于检查应用源码。Windows 安装包用 `npm run dist:win` 构建。当前使用未签名安装包，Windows 下载或运行时可能提示未知发布者。发货使用当前 1.0.3 安装包；项目里的旧包已删除。
