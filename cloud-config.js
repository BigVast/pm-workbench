/**
 * 云服务公共配置（publicConfig）。
 * 这三个值由 workbuddy_cloud_service activate 返回，可以安全地出现在前端代码里。
 * endpoint 必须原样使用，不要从 location 推导，也不要硬编码成其它域名。
 */
window.WB_CLOUD_CONFIG = {
  resourceId: 'wbcs_BBqbmgynz6zYHRg3LnUya0',
  endpoint: 'https://pm-workbench-76041.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_vVWrtizwhT3CW8DBQoZWut_da2HWla6a92WpjDlPTAmrETBn052QKZV'
};
