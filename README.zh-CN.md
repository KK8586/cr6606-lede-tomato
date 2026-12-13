# CR6606 / LEDE / FreshTomato 移植工程

状态：本文记录最初的无 LuCI 基线设计；最新独立界面第一阶段范围和验证状态见 [MANAGER.zh-CN.md](MANAGER.zh-CN.md) 及具体 Actions 运行。**未完成全部管理功能，未进行设备启动或刷写测试**。本工程没有连接或修改路由器。

## 锁定版本

2026-12-14 查询到的 Lean LEDE master：`4c99a1b508c75ce41237f5826bc4a7f43b583b07`，上游提交时间 2026-12-11。这里的“最新”指查询时的 master 快照，并不等同于官方 OpenWrt 最新稳定发行版。

- [LEDE 提交](https://github.com/coolsnowwolf/lede/commit/4c99a1b508c75ce41237f5826bc4a7f43b583b07)
- [CR6606 设备树](https://github.com/coolsnowwolf/lede/blob/4c99a1b508c75ce41237f5826bc4a7f43b583b07/target/linux/ramips/dts/mt7621_xiaomi_mi-router-cr6606.dts)
- [LEDE 默认软件包](https://github.com/coolsnowwolf/lede/blob/4c99a1b508c75ce41237f5826bc4a7f43b583b07/include/target.mk)
- [FreshTomato 参考提交](https://github.com/FreshTomato-Project/freshtomato-arm/tree/21bc3ba9976fc75a2be4e3f57d0cff1866a560df)

CR6606 是 MT7621/MIPS 平台；FreshTomato ARM 整机固件不可用于此设备。移植目标是它的管理体验和可复用界面代码，保留 OpenWrt 内核、驱动及配置体系。

## 在 Linux 上准备源码

本机 Windows 没有可用 WSL/Linux 环境，也没有可用 git 命令，因此本轮仅运行了 Python 工具测试，没有运行下列构建过程。准备脚本需要联网、Linux 原生文件系统、Git、完整 OpenWrt 构建依赖；不要在 Windows NTFS 目录构建。可使用有足够空间的 Ubuntu 编译机。依赖以锁定 LEDE 的上游构建说明为准，脚本只检测部分关键命令。

将本目录复制到 Linux 用户目录，在本目录执行：

```sh
python3 -m unittest -v test_checks
python3 prepare.py "$HOME/cr6606-lede-build"
cd "$HOME/cr6606-lede-build"
make download -j8
make -j"$(nproc)" V=s
```

准备脚本只接受尚不存在的源码目录，锁定 LEDE 主仓库提交，更新并安装上游 feeds，记录实际 feed revisions，移除默认包列表中的 LuCI 和 default-settings，运行 defconfig 并检查是否被依赖带回。遇到强制依赖则报错。设备定义负责默认无线驱动选择，本工程没有擅自替换驱动或改写分区。

**feeds 首次仍取上游当时的版本**：生成的 resolved-feeds.json 是版本记录，不是自动重放的 feed 锁；完整可复现构建尚待实现。LEDE 主仓库锁定不保证动态 feeds 与该快照兼容，需实际编译确认。

编译后，在本工程目录检查生成配置和全部 CR6606 镜像的软件包清单，例如：

```sh
python3 verify-no-luci.py "$HOME/cr6606-lede-build/.config"
python3 verify-no-luci.py "$HOME/cr6606-lede-build"/bin/targets/ramips/mt7621/*cr6606*.manifest
```

检查器拒绝包含 luci* / default-settings 的配置与清单，并拒绝空清单和格式错误。它只核查软件包选择，不能证明根文件系统不存在手工加入的 LuCI 文件；正式发布还要解包检查 /www、/usr/lib/lua/luci、/usr/share/luci、/usr/libexec/rpcd/luci* 等路径，审查自定义 files overlay 与 sysupgrade 保留清单。

本基线只有 SSH 管理。现在刷入会失去 Web 管理能力，不能作为“FreshTomato 界面完成版”。

## 界面移植设计

采用 OpenWrt 自己的 UCI / ubus / netifd / procd / mt76 管理设备；新服务提供认证、会话、CSRF 和字段白名单。不要将 Tomato NVRAM 映射成可任意写入的 UCI 代理，不要将 Tomato 的 PID 1 信号或任意 shell CGI 暴露给网页。

| 功能 | FreshTomato 依赖 | OpenWrt 适配目标 | 当前状态 |
| --- | --- | --- | --- |
| 模板与资源 | 自有 ASP `<% ... %>`、TCONFIG 宏 | 构建期模板处理或受限渲染，逐页资源依赖清点 | 未实现 |
| 登录、会话 | NVRAM 凭据、HTTP 认证、_http_id | 独立认证、退出、超时、CSRF；只绑定可信管理入口 | 未实现 |
| 总览 | sysinfo、status-data.jsx、WAN/LAN NVRAM | ubus system、network.interface、procfs；返回 JSON | 未实现 |
| 无线 | wl_ioctl / WLC_* / wlconf | iwinfo/nl80211、hostapd、UCI wireless | 未实现 |
| WAN/LAN/DHCP | nvram、rc network/service 动作 | UCI network/dhcp、netifd；应用超时回滚 | 未实现 |
| 防火墙/VLAN | Tomato iptables、Broadcom 交换机 | 根据 LEDE 实际 firewall4/nftables 与 DSA 支持重写 | 未实现 |
| 服务操作 | action_service + SIGUSR1 给 PID 1 | 固定操作白名单、procd/netifd | 未实现 |
| 备份恢复、升级 | Tomato cfg、TRX、MTD 写入 | OpenWrt 备份及 sysupgrade 校验；独立开发验收 | 未实现 |

第一个界面验收里程碑：登录/退出/过期 + 真实系统总览 + 修改主机名闭环。必须验证未登录拒绝读写、错误 CSRF 拒绝、特殊字符无注入、提交失败可报告、设备重启后持久化。完成后再逐项实现无线、网络、防火墙和维护功能。完整替代 LuCI 需要逐项功能验收，不能以静态界面截图代替。

## 上游许可记录

仓库根目录 GPLv3 文本与部分文件头的使用限制并不一致。以下链接固定到研究提交；本工程没有将这些页面或 httpd 源码复制进可发布软件包。

- [根许可证](https://github.com/FreshTomato-Project/freshtomato-arm/blob/21bc3ba9976fc75a2be4e3f57d0cff1866a560df/LICENSE.md)
- [status-overview.asp](https://github.com/FreshTomato-Project/freshtomato-arm/blob/21bc3ba9976fc75a2be4e3f57d0cff1866a560df/release/src-rt-6.x.4708/router/www/status-overview.asp)
- [tomato.js](https://github.com/FreshTomato-Project/freshtomato-arm/blob/21bc3ba9976fc75a2be4e3f57d0cff1866a560df/release/src-rt-6.x.4708/router/www/tomato.js)
- [httpd.c](https://github.com/FreshTomato-Project/freshtomato-arm/blob/21bc3ba9976fc75a2be4e3f57d0cff1866a560df/release/src-rt-6.x.4708/router/httpd/httpd.c)

页面/脚本文件头包含 “For use with Tomato Firmware only. No part of this file may be used without permission.”；httpd.c 还有历史 CyberTAN 声明。需要进一步厘清具体文件的授权链；不能仅凭根许可证宣称整套 GUI 都可自由再分发。可以继续开发独立的 OpenWrt 后端；如需独立重写前端，应明确标为重写，不应声称是原项目已完成移植。

## 上机前剩余条件

1. 可用的 Linux 编译机，完成真实 feeds 解析、交叉编译、镜像清单与根文件系统验证。
2. 当前设备版本、board_name、/proc/mtd、UBI 与 U-Boot/分区是否修改。可使用上级工程已有只读采集脚本收集，不要发送密码、私钥、无线密钥。
3. 在确认刷机布局、恢复方式后，优先验证适配的 initramfs 启动路径；本工程不提供未经设备核验的自动刷写命令。
4. 管理服务打包安装及真实设备功能测试。跨 swconfig/DSA、不同分区或不同版本时，旧配置的直接保留需要另行验证；旧 overlay 保留也可能重新带回 LuCI 文件。

## 本轮验证结果

Python unittest 4 项通过：默认包移除保留路由组件、已选 LuCI y/m 处理、清单拒绝 LuCI/default-settings/空或错误格式、配置中的 LuCI 模块拒绝。尚未进行 make defconfig、固件构建、浏览器验证或设备测试。
