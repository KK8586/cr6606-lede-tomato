# 使用 GitHub Actions 云编译

不需要实体 Linux 编译机。GitHub Actions 的 Ubuntu runner 会临时提供 Linux 环境，完成后销毁；源码、工作流和下载的产物保存在 GitHub。此流程先构建无 LuCI、仅 SSH 管理的实验基线，FreshTomato 界面尚未实现。

## 上传与启动

1. 在你的 GitHub 账号创建一个仓库，例如 `cr6606-lede-tomato`。公开仓库使用标准 GitHub 托管 runner 的计费政策通常更适合开源构建；私有仓库受账户额度及计费政策约束，运行前查看 GitHub 当前 Actions 额度。
2. 把本目录的内容作为仓库根目录上传，**包含隐藏的 `.github` 目录**。不要只把整个目录放到仓库的下一层；GitHub 只识别仓库根目录下 `.github/workflows` 中的工作流。
3. 仓库根目录应同时有 `prepare.py`、`sources.lock.json`、`cr6606-no-luci.seed`、`verify-no-luci.py`、`test_checks.py`，以及 `.github/workflows/build-cr6606.yml`。压缩包不能直接作为仓库源码上传，必须先解压。
4. 打开仓库 **Actions → CR6606 LEDE without LuCI → Run workflow**。如果 Actions 被禁用，先在仓库设置启用。
5. 完成后打开该次运行的 **Artifacts**：成功时下载 `cr6606-ssh-only-编号`；失败时下载 `cr6606-diagnostics-编号`。后者含日志和可获取的配置，便于排错。

GitHub 网页上传可能不方便创建隐藏目录。可以先上传普通文件，再用 **Add file → Create new file** 创建 `.github/workflows/build-cr6606.yml`，将本地同名文件全文粘贴进去并提交。不要把 YAML 放进 Markdown 代码围栏。

## 流程行为与限制

- 手动触发，不会在每次提交时自动启动长时间编译。
- 锁定 LEDE 主仓库提交；feeds 首次仍在线更新，实际版本记录在产物中，因此尚未保证完整可复现构建。
- 安装依赖后运行工具测试，生成配置并检查 LuCI，下载源码，以 2 个并行任务编译，再检查 CR6606 软件包清单。
- 作业上限 350 分钟。完整源码构建可能因 runner 磁盘、内存、网络、上游变化或时限失败；编译成功与否须以首次实际 Actions 结果为准。
- 不需要路由器密码，也不需要额外 GitHub PAT；工作流只有仓库内容读取权限，只上传运行产物，不自动发布 Release 或刷写设备。
- 固件产物保存 14 天，诊断保存 7 天，以仓库或组织允许的保留策略为准。
- 当前没有图形管理界面。软件包检查通过也不能替代根文件系统、旧 overlay 残留及真实硬件验证，不应直接当作完成版刷入。

## 当前验证状态

本地 Python 构建检查测试已通过。云编译工作流已生成并人工审查，但还没有上传到你的仓库，也没有实际运行 GitHub Actions。要继续远程提交或查看构建结果，需要你提供仓库 URL 及当前可用的 GitHub 授权方式；不要在聊天中发送密码、访问令牌或私钥。
