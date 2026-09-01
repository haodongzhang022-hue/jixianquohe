# @dsh-external/cnb-wake

云端 CNB 任务唤醒守护：扫描 .cloud-sync/inbox 增量，登记接力卡并唤醒本地协作

由 dsh-super-injector dev_scaffold_plugin 生成。

## 构建与注入

```bash
DSH_CHECKOUT=<checkout> bash scripts/build.sh
# 注入器环境内：dev_inject_plugin <本目录>
```
