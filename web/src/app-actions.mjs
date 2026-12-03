// Request errors, their user-facing messages and shared formatting: used by the app shell and every session view.

export const ADMIN_OWNER_STORAGE_KEY = 'neoctl-web.adminOwnerUsername'

export const ACTION_ERROR_MESSAGES = {
  INVALID_REQUEST: '请求参数无效',
  SESSION_ACTIVE: '当前会话不能删除，请先切换到其他会话',
  SESSION_RUNNING: '运行中的会话不能删除，请等待运行结束',
  SESSION_NOT_FOUND: '会话不存在或已被删除',
  SESSION_RESUME_FAILED: '打开会话失败',
  RUNTIME_UNAVAILABLE: '核心连接暂时不可用，请稍后重试',
  SESSION_CREATE_FAILED: '新建会话失败',
  SESSION_DELETE_FAILED: '删除会话失败',
  PLUGIN_UPDATE_BLOCKED: '模型回答期间不能修改会话插件',
  PLUGIN_NOT_CONFIGURED: '插件功能未配置',
  PLUGIN_INVALID: '插件配置无效',
  PLUGIN_UPDATE_FAILED: '插件配置更新失败',
  PLUGINS_LOCKED: '插件配置已由环境变量锁定',
  TOOL_UPDATE_BLOCKED: '模型回答期间不能修改会话工具',
  TOOL_NOT_CONFIGURED: '工具配置功能未启用',
  TOOL_INVALID: '工具配置无效',
  TOOL_UPDATE_FAILED: '工具配置更新失败',
  PROMPT_UPDATE_FAILED: '提示词更新失败',
  PROMPT_INVALID: '提示词内容无效',
  FAST_MODE_UPDATE_FAILED: '快速模式切换失败',
  CONTEXT_WINDOW_UPDATE_BLOCKED: '回答期间不能调整上下文窗口',
  CONTEXT_WINDOW_INVALID: '请输入大于 0 的整数',
  CONTEXT_WINDOW_UPDATE_FAILED: '上下文窗口调整失败',
  CWD_NOT_CONFIGURED: '当前运行时不支持工作目录切换',
  CWD_INVALID: '路径不存在或不可访问',
  CWD_UPDATE_BLOCKED: '模型回答期间不能切换工作目录',
  CWD_UPDATE_FAILED: '工作目录切换失败',
  CWD_CREATE_FAILED: '文件夹新建失败',
  CWD_DELETE_FAILED: '只能删除空文件夹，且不能删除当前目录或其上级目录',
  LOGIN_INVALID: '模型配置无效',
  LOGIN_SAVE_FAILED: '模型配置保存失败',
  API_NOT_FOUND: '当前运行时不支持此功能，请重启服务',
  WEB_REQUEST_FAILED: '请求处理失败',
}

export class ActionRequestError extends Error {
  constructor(message, code = '') {
    super(message)
    this.name = 'ActionRequestError'
    this.code = code
  }
}

export function requestError(value, status) {
  const code = String(value?.errorCode || (status === 404 ? 'API_NOT_FOUND' : ''))
  return new ActionRequestError(value?.error || `请求失败（${status}）`, code)
}

export function actionErrorMessage(error, fallback = '操作失败') {
  const code = String(error?.code || '')
  if (code && ACTION_ERROR_MESSAGES[code]) return ACTION_ERROR_MESSAGES[code]
  const detail = String(error?.message || error || '').trim()
  return detail ? `${fallback}：${detail}` : fallback
}

export function formatSessionTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
}
