# 轻阅桌面客户端

本仓库维护 Electron 桌面客户端。管理后台、兑换码接口、数据库表结构和部署配置已迁至私有仓库 [qingyue-license](https://github.com/userWang123541/qingyue-license)。

## 开发与发布

使用 Node.js 24 和 npm，在仓库根目录运行 `npm ci` 安装依赖，运行 `npm run dev` 启动开发模式。

- `npm run typecheck` 检查类型。
- `npm run build` 构建客户端。
- `npm run dist:win` 生成 Windows 安装包。

## 授权

客户端通过 [license-config.ts](src/main/license-config.ts) 中的地址访问云端授权服务，并使用公钥验证授权凭证。修改服务域名或轮换公钥时，需同步核对服务端的 `license-config.mjs` 和已发布客户端的兼容性。

客户端开发及打包不需要管理口令、签名私钥、兑换码加密密钥或 Cloudflare 凭据。
