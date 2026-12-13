# 独立管理界面：第一阶段实验

本包是独立重写的 Tomato 风格管理前端及 OpenWrt 适配层，不包含 FreshTomato 的 ASP/httpd/tomato.js，也不是 FreshTomato 官方发行。当前实现登录、退出、系统总览、主机名读写。无线、WAN/LAN、DHCP、防火墙、VLAN、升级、备份恢复尚未实现。基线及本阶段均未真机测试。

## 构建

GitHub Actions 的 `CR6606 LEDE without LuCI` 手动运行时，选择 `with_manager=true`。默认 false 保留 SSH 基线。准备脚本会复制本地软件包、选择 `CONFIG_PACKAGE_tomato-manager=y`、继续执行无 LuCI 检查。

Linux 等价命令：

```sh
python3 prepare.py "$HOME/cr6606-manager-build" --with-manager
make -C "$HOME/cr6606-manager-build" download -j8
make -C "$HOME/cr6606-manager-build" -j2 V=s
```

## 设备验证入口

只用于已经确认分区/启动布局的干净实验镜像，不提供自动刷机；保留旧 overlay 可能带回 LuCI 及旧 RPC 权限，不能据新镜像清单判定设备已完全移除 LuCI。

首次先用可信 LAN 上的 SSH 执行系统 `passwd` 设置 root 密码，然后执行 `/etc/init.d/tomato-manager restart`。密码保护在服务启动时检查；修改或清空系统密码后应立即停止并重新启动本服务，不能把 procd 的 file 参数当作文件变化监控。浏览器访问 LAN IPv4 的 `https://<路由器地址>/`。自签名证书必须通过可信渠道确认。本阶段没有匿名网页初始化，没有共用默认密码。

服务仅绑定 netifd 的 lan IPv4 地址，不启用 IPv6或全地址监听，不添加 WAN 防火墙放行；访客网络等还需现有防火墙隔离。绑定 LAN 地址并不等同于自动禁止所有其它网络路由到该地址，真机必须检查 WAN/guest 的实际访问限制。地址变化通过 iface hotplug 重新绑定。

## 接口及权限

- 原生 rpcd `session.login` 校验系统 root 密码；`session.destroy` 退出。前端内存持有 token，刷新页面需重新登录；请求体显式携带 token，不使用 cookie、URL或本地持久存储。
- CORS、no_ubusauth 均不启用。保持同源请求，HTTPS、无第三方资源、CSP、DOM 安全输出。没有另造 CSRF cookie；依赖显式 bearer token 及浏览器同源限制，仍需实际接口测试。
- 严格 ACL 只允许 system.board/info、network.interface.wan.status、session.access/destroy、tomato.manager.get_hostname/set_hostname。无通用 UCI 写入、file.exec 或会话授权接口。
- hostname 接口只接受单个 1–63 位 ASCII 主机标签（首尾字母或数字，中间可连字符）；固定修改唯一 system 类型 section 的 hostname。拒绝其它字段、歧义配置、无效会话，不使用 shell 执行用户输入。
- 本阶段直接将配置主机名同步到内核 hostname。没有完成 DHCP/DNS 相关服务联动；这些将在网络适配阶段处理。持久化与运行时不一致必须显示失败或部分应用，不能显示完成。
- `90-tomato-manager` 面向全新镜像，收紧默认 root RPC ACL 并禁用默认全地址 uhttpd 服务；不应未经审查当作已有系统的通用安装包。

## 验证与限制

`Manager host checks` 执行构建守卫、Node RPC 客户端测试、C 主机名校验测试、初始化失败行为测试及 shell 语法检查，并用 Chromium 和模拟路由器 RPC 检查页面交互。Windows 本地已通过 7 项构建守卫、12 项前端单元测试、2 项根目录检查，以及启用原始 CSP 的 Chromium 登录/总览/主机名保存和失败/退出/过期/XSS 字符串显示测试；Linux 专用初始化与 C 测试以云端结果为准。模拟 RPC 不能证明原生 rpcd 的真实鉴权行为。完整固件构建将验证目标 MIPS 编译与依赖。以上均不能代替路由器运行验收。

真机验收必须覆盖：无密码服务关闭，正确/错误密码，未登录/无效/退出/过期 token，越权 UCI和会话接口拒绝，错误参数拒绝，持久化失败报告，保存后读取、重启后保持，WAN/guest/非管理IPv6隔离，以及浏览器 HTTPS 与交互。未完成这些检查前，不能称为可替代 LuCI 的完成版。
