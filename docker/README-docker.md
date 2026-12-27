# 内网服务器 Docker 部署

按《内网服务器安全开发规范》部署：程序和 nginx 都在 Docker 里，程序端口只绑 `127.0.0.1`，同事统一通过 nginx 用 HTTPS 访问；服务器不需要上外网，也不需要 sudo（运维账号在 docker 组里即可）。

同事只需要记一个地址：**办公门户 `https://<服务器>`**，门户页列出这台服务器上的所有系统，点击进入；第一次使用时，门户页上有安装内网证书的说明。

## 服务器上的目录

| 位置 | 内容 |
|---|---|
| `~/apps/gateway/` | 这台服务器统一的 HTTPS 入口（nginx）。`conf.d/` 里每个程序一个站点文件，`portal/` 是门户页，`certs/` 是证书，`ca/` 是内网 CA |
| `~/apps/contract-register/` | 合同系统：`docker-compose.yml`、`.env`（版本号、端口、服务器名）、脚本 |
| `~/apps/contract-register/data/` | 全部数据：数据库、合同原件、付款凭证、设置、密钥文件 `secret.key`（权限 700） |
| `~/backups/contract-register/` | 每日备份（03:00，保留 14 天），`backup.log` 每次写一行 `backup ok` 或 `backup FAILED` |

端口登记：

| 端口 | 用途 | 访问范围 |
|---|---|---|
| 80 / 443 | nginx：办公门户（80 只跳转到 443） | 内网 |
| 8444 | nginx：合同系统（HTTPS） | 内网 |
| 127.0.0.1:8100 | 合同系统程序 | 仅本机（nginx） |

新程序接入时：在 `conf.d/` 加站点文件（自己的 HTTPS 端口），在 `docker/gateway/portal/index.html` 里加一张卡片，登记端口。

## 发布一个新版本

1. **在管理员电脑上**（Docker Desktop，能上外网）：本地测试通过后运行
   `powershell -ExecutionPolicy Bypass -File docker\build_release.ps1`。
   程序镜像基于内网统一基础镜像 `sipg/python-base:3.12.16-bookworm`（仓库 sipg-intranet 的 `python-base/`），本机没有时先运行该目录的 `build.ps1`。
   生成 `docker\dist\contract-register-<版本>\`，里面有程序镜像、nginx 镜像（按官方 digest 拉取）、各自的 `.sha256`，以及部署脚本。
2. 用该程序的部署密钥上传到服务器 `/tmp`：
   `scp -i ~/.ssh/contract_register_intranet -r docker\dist\contract-register-<版本> develop@<服务器>:/tmp/`
3. 在服务器上运行（第一次可以加 `SERVER_NAME=服务器IP`）：
   `bash /tmp/contract-register-<版本>/deploy.sh`

   脚本依次：核对镜像 SHA256 → 更新前备份 → 启动新版本并检查首页和接口 → 安装 nginx 站点文件，`nginx -t` 通过才重载 → 经 HTTPS 再检查一次。任何一步失败都会自动回到上一版本和更新前的数据。
4. 从员工电脑实际打开一次，确认能登录、主要页面正常。
5. 删除 `/tmp/contract-register-<版本>`。

手动回到上一版本：`bash ~/apps/contract-register/deploy.sh --rollback`

## 日常

- 状态和日志：`cd ~/apps/contract-register && docker compose ps`，`docker compose logs -f --tail 100`；或在 Portainer 里看（只看日志、启停，不在 Portainer 里改配置）。
- 立即备份：`bash ~/apps/contract-register/backup.sh`
- 恢复演练（上线前一次，以后每季度一次）：`bash ~/apps/contract-register/restore-check.sh`。在临时容器里用最新备份启动，检查数据库完整、能登录，然后自动删除，不影响正在运行的系统。
- 备份方式（增量）：每次备份生成一个小的压缩包（数据库、设置、配置和文件清单）；上传的文件单独存放在 `~/backups/contract-register/files/`，相同内容只存一份，每天只复制新增的文件。程序中已删除的文件，在保留期（14 天）内的备份里仍可恢复，之后自动清理。
- 异地备份：每周把 `~/backups/contract-register/` 里最新的压缩包**连同 `files/` 目录**拷到另一台服务器或共享存储（`rsync -a`），缺少 `files/` 时无法恢复上传的文件。备份里有密码哈希和密钥，按机密文件保管，不发聊天工具。

## 从备份恢复

```bash
cd ~/apps/contract-register
docker compose down
mv data data.old_$(date +%Y%m%d)
python3 backup_files.py restore ~/backups/contract-register/<备份文件>.tar.gz ~/backups/contract-register/files data
docker compose up -d
```

恢复时逐个核对文件的 SHA256，缺少或损坏会停止并提示。2026-12-24 以前的完整备份包用同一条命令恢复。

`data/secret.key` 必须和数据库一起恢复：设置里保存的 API Key 是用它加密的。

## HTTPS 证书

第一次部署时自动生成一个内网 CA（`~/apps/gateway/ca/`，有效期 10 年）并用它签发服务器证书（服务器 IP，825 天）。员工电脑打开 `http://<服务器>/ca.crt` 下载 CA 证书，双击 → 安装证书 → 本地计算机 → 放到"受信任的根证书颁发机构"，浏览器就不再提示；以后这台服务器上的其他程序用同一个 CA 签发，不用再装。CA 私钥 `ca.key` 不放在服务器上：首次安装后已移到管理员电脑离线保存（拿到它的人可以签发任何网站的证书，员工电脑都会信任）。服务器证书到期前（当前到 2029-03），把 `ca.key` 临时拷回 `~/apps/gateway/ca/`（权限 600），删除 `~/apps/gateway/certs/server.crt`，运行一次 deploy.sh 重新签发，完成后再删除服务器上的 `ca.key`。私钥不在时 deploy.sh 会停止并提示，不会生成新的 CA。以后有公司内部 CA 时，把签发的证书换成 `~/apps/gateway/certs/fullchain.crt`（服务器证书 + 中间证书）和 `server.key`，再运行 `cd ~/apps/gateway && docker compose exec nginx nginx -t && docker compose exec nginx nginx -s reload`。

## 内网代码仓库

服务器上保存一份代码副本：`~/git/contract-management-system.git`（纯 git 仓库，仅通过 SSH 访问，不开放端口）。每天 03:20 打包备份到 `~/backups/git/`，保留 14 天。

- 访问密钥：管理员电脑上的 `~/.ssh/git_intranet`，服务器上限定为只能推送和拉取代码（git-shell），不能登录执行命令。`~/.ssh/config` 中配置主机别名 `intranet-git`。
- 地址：`intranet-git:git/contract-management-system.git`
- 同步：`build_release.ps1` 每次打包后，自动把 GitHub 上的全部分支同步到内网仓库（需连接 VPN）。
- GitHub 无法访问时：`git clone intranet-git:git/contract-management-system.git`，在本地修改后推送到内网仓库并照常打包发布。

## 更新依赖版本

`requirements.lock` 固定了每个 Python 包的版本和 SHA256。改 `requirements.txt` 后在管理员电脑上重新生成：

```
docker run -i --rm python:3.12-slim-bookworm sh -c "pip install -q pip-tools && cat > /tmp/r.in && cd /tmp && pip-compile -q --generate-hashes --strip-extras -o - r.in" < requirements.txt
```

Python 基础镜像统一在 sipg-intranet 的 `python-base/Dockerfile` 里按 digest 固定，升级时改那里并重建所有程序；`build_release.ps1` 里的 nginx 同样按 digest 固定，升级时换成新版本的官方 digest。
