import config from './config.js';
import { handleAuthExpired } from './auth.js';
import { showLoading, hideLoading } from './loading.js';

/**
 * 取本地缓存的登录 token
 * @returns {string} 没有则返回空字符串
 */
function getStoredToken() {
    const token = uni.getStorageSync('token');
    return token ? String(token) : '';
}

/**
 * 构造上传接口的鉴权 header
 * 与 utils/request.js、utils/stream-request.js 保持同一套规则：
 * Authorization: Bearer <token>
 *
 * 注意：token 只从本地缓存取，绝不接受调用方随手传进来的字符串。
 * 之前 ai-chat 页面把「文件名」当成第二个参数传进来（uploadSingleSpeciallyFile(filePath, fileName)），
 * 拼出来的头是 `Authorization: Bearer 报告.pdf`，后端 HTTPBearer 校验一律 401，
 * 而 401 又触发清登录态回登录页 —— 于是重新登录后上传仍然 401，形成死循环。
 *
 * @param {string} [token] 显式指定的 token（内部/调试用）；不传则读本地缓存
 * @returns {Object} 需要附加的请求头
 */
function buildAuthHeader(token) {
    const finalToken = token || getStoredToken();
    return finalToken ? { Authorization: 'Bearer ' + finalToken } : {};
}

/**
 * 从上传失败的响应体里取后端给的原因
 * FastAPI 的 HTTPBearer 失败时是 {"detail":"未登录"/"Token无效"}，
 * 业务失败时是 {"code":"500","msg":"..."}，两种都兜一下，日志和提示才有信息量。
 * @param {*} raw uploadFile 返回的原始 data（字符串）
 * @returns {string}
 */
function parseErrorDetail(raw) {
    if (!raw) return '';
    try {
        const body = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (typeof body.detail === 'string') return body.detail;
        if (typeof body.msg === 'string') return body.msg;
        if (Array.isArray(body.detail) && body.detail.length) {
            // FastAPI 422 校验错误的 detail 是数组
            return body.detail.map(item => item.msg || '').filter(Boolean).join('；');
        }
    } catch (e) {
        // 非 JSON（比如网关返回的 HTML 错误页），直接把原文截一段出来
        return String(raw).slice(0, 120);
    }
    return '';
}

/**
 * 鉴权失败（401）统一处理：清掉登录态并回登录页
 *
 * 之前这里只 removeStorageSync('token')，userInfo 留在本地，于是留下「有用户信息、
 * 没凭证」的半登录态：页面以为还登录着，继续发请求，后端全部回 401「未登录」。
 * 现在统一交给 handleAuthExpired（token 和 userInfo 一起清 + 跳登录页）。
 */
function handleUnauthorized(detail) {
    handleAuthExpired(detail || '登录已失效，请重新登录');
}

/**
 * 401 时把「到底哪里不对」打到控制台：
 * 是压根没带 Authorization（本地没 token），还是带了但后端不认（token 过期 / 拼错）
 */
function logAuthFailure(url, header, detail) {
    const auth = header.Authorization || '';
    console.error(
        '[upload] 401 未授权',
        url,
        auth
            ? `Authorization 已携带（Bearer 后 ${auth.length - 7} 字符）`
            : 'Authorization 缺失（本地没有 token）',
        detail || '(响应体为空)'
    );
}

/**
 * 通用文件上传工具（支持多文件，最多3个）
 * 上传接口：/file/upload_file
 * 返回：上传成功的文件列表 { filename, url }
 */
export async function uploadFiles() {
    return new Promise((resolve, reject) => {
        // 1. 选择文件（最多3个，不限类型）
        uni.chooseImage({
            count: 3,
            sizeType: ['compressed'],
            // 允许相册 + 拍照（如果要纯文件选择，可改成 type:all）
            sourceType: ['album', 'camera'],
            success: async (res) => {
                const tempFilePaths = res.tempFilePaths
                const uploadResults = []

                try {
                    // 2. 循环上传
                    for (const filePath of tempFilePaths) {
                        const result = await uploadSingleFile(filePath)
                        uploadResults.push(result)
                    }

                    // 3. 返回所有成功上传的文件
                    resolve(uploadResults)
                } catch (err) {
                    reject(err)
                }
            },
            fail: (err) => {
                reject(err)
            }
        })
    })
}

/**
 * 上传单个文件（内部方法）
 * @param {string} filePath 临时文件路径
 * @returns {Promise<{filename, url}>}
 */
function uploadSingleFile(filePath) {
    return new Promise((resolve, reject) => {
        showLoading('上传中...')

        const url = config.baseURL + '/file/upload_file'
        const header = buildAuthHeader()

        uni.uploadFile({
            url: url,
            filePath: filePath,
            name: 'file',
            // 鉴权：带当前登录 token，未登录时不加（此时后端会返回 401）
            header: header,
            method: 'POST',
            success: (uploadRes) => {
                // 401 和其它接口一样走统一处理（清登录态 + 回登录页），
                // 不要当成普通业务失败只弹一句 toast，否则用户会一直停留在半登录态
                if (uploadRes.statusCode === 401) {
                    const detail = parseErrorDetail(uploadRes.data)
                    logAuthFailure(url, header, detail)
                    handleUnauthorized(detail)
                    reject(makeAuthError(detail))
                    return
                }
                try {
                    const data = JSON.parse(uploadRes.data)
                    if (data.code === 200 || data.code === '200') {
                        resolve(data.data)
                    } else {
                        uni.showToast({
                            title: data.msg || '上传失败',
                            icon: 'none'
                        })
                        reject(data.msg)
                    }
                } catch (e) {
                    uni.showToast({ title: '解析失败', icon: 'none' })
                    reject(e)
                }
            },
            fail: () => {
                uni.showToast({ title: '上传请求失败', icon: 'none' })
                reject('上传失败')
            },
            complete: () => {
                hideLoading()
            }
        })
    })
}

/**
 * 构造一个带标记的鉴权错误
 * 调用方据此跳过「上传失败」这类泛化提示（401 的提示已由 handleAuthExpired 统一弹过），
 * 避免两个 Toast 叠在一起看不懂。
 */
function makeAuthError(detail) {
    const error = new Error(detail || '未登录或登录已失效');
    error.statusCode = 401;
    error.isAuthError = true;
    return error;
}

/**
 * 通用单文件上传（对外暴露，页面直接调用）
 * 上传接口：/file/upload_file（需要登录鉴权）
 *
 * 第二个参数只接受对象形式：{ token }。
 * 这样即使调用方误把文件名/其他字符串传进来，也只会被忽略（回落到本地缓存的 token），
 * 而不会拼出一个必然 401 的 Authorization 头。
 *
 * @param {string} filePath 临时文件路径
 * @param {{ token?: string }} [options] 可选；token 不传则自动读本地缓存 'token'
 * @returns {Promise<{filename: string, url: string}>} 上传结果
 */
export async function uploadSingleSpeciallyFile(filePath, options) {
    return new Promise((resolve, reject) => {
        // ================== 可选：图片格式校验（取消注释即可开启） ==================
        // const extMatch = filePath.match(/\.(\w+)$/)
        // const ext = extMatch ? extMatch[1].toLowerCase() : ''
        // const allowExt = ['jpg', 'jpeg', 'png']
        // if (!allowExt.includes(ext)) {
        //   uni.showToast({ title: '仅支持 jpg、jpeg、png', icon: 'none' })
        //   reject('格式不支持')
        //   return
        // }

        // 防呆：旧调用方可能传了字符串（比如文件名），这里只认 { token } 对象
        let explicitToken = '';
        if (options && typeof options === 'object') {
            explicitToken = options.token ? String(options.token) : '';
        } else if (options) {
            console.warn(
                '[upload] 第二个参数应为 { token } 对象，收到的是：',
                options,
                '已忽略，改用本地缓存的 token'
            );
        }

        const url = config.baseURL + '/file/upload_file'
        const header = buildAuthHeader(explicitToken)

        // 本地没有 token 就不发这一趟：请求必然 401，还会把用户踢回登录页
        if (!header.Authorization) {
            uni.showToast({ title: '请先登录后再上传', icon: 'none' })
            const error = makeAuthError('请先登录后再上传');
            reject(error)
            return
        }

        showLoading('上传中...')

        uni.uploadFile({
            url: url,
            filePath: filePath,
            name: 'file',
            header: header,
            method: 'POST',
            success: (uploadRes) => {
                // 未登录 / token 过期：后端返回 401
                if (uploadRes.statusCode === 401) {
                    const detail = parseErrorDetail(uploadRes.data)
                    logAuthFailure(url, header, detail)
                    handleUnauthorized(detail)
                    reject(makeAuthError(detail))
                    return
                }
                try {
                    const data = JSON.parse(uploadRes.data)
                    if (data.code === 200 || data.code === '200') {
                        resolve(data.data)
                    } else {
                        uni.showToast({ title: data.msg || '上传失败', icon: 'none' })
                        reject(data.msg)
                    }
                } catch (e) {
                    uni.showToast({ title: '上传解析失败', icon: 'none' })
                    reject(e)
                }
            },
            fail: () => {
                uni.showToast({ title: '上传请求失败', icon: 'none' })
                reject('上传失败')
            },
            complete: () => {
                hideLoading()
            }
        })
    })
}
