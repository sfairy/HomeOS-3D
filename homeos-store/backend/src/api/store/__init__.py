"""商店前台 API：``/store/v1/*``。

- ``routes.py``：宿主路由（登录 / 会话 / 导航数据）
- ``auth.py`` ``services/catalog_view.py`` ``orders.py`` ``referrals.py``（商品目录缓存在 ``commerce/products_cache.py``）
- ``services/account_session.py`` / ``services/verification.py``：会话、客户与验证码共用助手

**不在本文件 eager 导入子模块**：注册顺序由 ``app.py`` 决定。
"""
