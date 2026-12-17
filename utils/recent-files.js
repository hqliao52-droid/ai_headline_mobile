/**
 * 近期文件工具类（AI 问答页「+ → 近期文件」数据源）
 * Key: 'recent_upload_files_<userId>'
 * Max Count: 6 —— 与单次最多上传/发送 6 个附件保持一致
 *
 * 保存逻辑与 utils/history.js 的「最近阅读」一致：
 * 按用户隔离存本地缓存、按 URL 去重、新文件放最前、超出条数截断。
 */

const RECENT_FILES_KEY = 'recent_upload_files';
export const MAX_RECENT_FILES = 6;

/**
 * 获取当前用户的存储 Key
 * @param {String|Number} userId - 用户ID
 */
function getFilesKey(userId) {
  if (!userId) {
    console.warn('获取近期文件时缺少 userId，可能导致数据混淆');
    return RECENT_FILES_KEY;
  }
  return `${RECENT_FILES_KEY}_${userId}`;
}

/**
 * 读本地列表，异常 / 脏数据一律当空数组处理
 * @param {String} key - storage key
 * @returns {Array}
 */
function readList(key) {
  try {
    const data = uni.getStorageSync(key);
    return Array.isArray(data) ? data : [];
  } catch (e) {
    console.error('读取近期文件失败', e);
    return [];
  }
}

/**
 * 写本地列表
 * @param {String} key - storage key
 * @param {Array} list - 待写入的记录
 */
function writeList(key, list) {
  try {
    uni.setStorageSync(key, list);
  } catch (e) {
    console.error('保存近期文件失败', e);
  }
}

/**
 * 添加一条上传成功的文件记录
 * @param {Object} file - 上传接口返回的文件对象，至少包含 url，可带 filename
 * @param {String|Number} userId - 用户ID
 * @returns {Array} 更新后的记录列表（供列表直接刷新）
 */
export function addRecentFile(file, userId) {
  if (!file || !file.url) return [];
  if (!userId) {
    console.error('添加近期文件失败：缺少 userId');
    return [];
  }
  const key = getFilesKey(userId);

  // 1. 获取现有记录
  let list = readList(key);

  // 2. 按 URL 去重：同一个文件重新上传后移到最前面
  list = list.filter(item => item && String(item.url) !== String(file.url));

  // 3. 只保留展示/发送需要的字段，避免把上传响应的其它信息也存进去
  const simpleFile = {
    filename: file.filename || '',
    url: file.url,
    uploaded_at: Date.now()
  };

  // 4. 最新的放最前
  list.unshift(simpleFile);

  // 5. 超出上限截断
  if (list.length > MAX_RECENT_FILES) {
    list = list.slice(0, MAX_RECENT_FILES);
  }

  // 6. 写回本地缓存
  writeList(key, list);
  return list;
}

/**
 * 获取近期文件（最新的在最前）
 * @param {String|Number} userId - 用户ID
 * @returns {Array}
 */
export function getRecentFiles(userId) {
  if (!userId) return [];
  const list = readList(getFilesKey(userId));
  // 过滤掉早期脏数据（没有 url 的记录无法作为附件发送）
  return list.filter(item => item && item.url);
}

/**
 * 删除单条近期文件记录
 * @param {String} url - 文件 URL
 * @param {String|Number} userId - 用户ID
 * @returns {Array} 删除后的记录列表
 */
export function removeRecentFile(url, userId) {
  if (!url || !userId) return [];
  const key = getFilesKey(userId);
  const list = readList(key).filter(item => item && String(item.url) !== String(url));
  writeList(key, list);
  return list;
}

/**
 * 清空近期文件
 * @param {String|Number} userId - 用户ID
 * @returns {Array} 空列表
 */
export function clearRecentFiles(userId) {
  if (!userId) return [];
  uni.removeStorageSync(getFilesKey(userId));
  return [];
}
