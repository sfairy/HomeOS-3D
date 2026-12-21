"""跨平台/领域共享的日志词表（避免 platform 反向依赖 domains.logs）。"""
from __future__ import annotations

BACKUP_PHASES: dict[str, str] = {
    "backup-export": "生成业务备份",
    "backup-inspect": "检查业务备份",
    "backup-restore": "恢复业务备份",
    "backup-workspace": "创建备份工作目录",
    "backup-drain-http": "等待业务请求排空",
    "backup-drain-ws": "等待实时连接排空",
    "backup-stop-ha": "停止 HA 连接",
    "backup-drain-studio": "等待户型导图保存",
    "backup-admin-check": "复核备份管理员身份",
    "backup-flush-studio": "补写待交付的户型文件",
    "backup-prune": "核对户型快照",
    "backup-snapshot": "读取数据库快照",
    "backup-decrypt": "解密 HA 连接凭据",
    "backup-pack": "打包业务素材",
    "backup-validate": "校验户型、模型与材质",
    "backup-manifest": "写入备份清单",
    "backup-encrypt": "加密备份文件",
    "backup-finalize": "完成备份文件生成",
    "backup-upload": "接收备份文件",
    "backup-open": "解密备份包",
    "backup-restore-check": "校验待恢复内容",
    "backup-rollback-copy": "保留恢复前的业务副本",
    "backup-restore-write": "写入恢复数据库",
    "backup-restore-files": "恢复业务文件",
    "backup-restore-commit": "提交恢复事务",
    "backup-reindex": "更新恢复后的索引与缓存",
    "backup-resume": "恢复 HA 连接与业务访问",
}

