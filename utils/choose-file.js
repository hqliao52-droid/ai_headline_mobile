/**
 * utils/choose-file.js
 * 跨端「选择任意文件」的统一封装
 *
 * 为什么要单独抽一个文件：
 *   uni.chooseFile 只支持 H5，App 端调用不会报错、也不会弹任何界面（静默失败），
 *   微信小程序要用 uni.chooseMessageFile。原来这些分支散在页面里，App 分支被注释掉后
 *   就出现了「真机点上传附件毫无反应」的问题 —— 页面拿到的 filePath 永远是空串。
 *
 * 各端实现：
 *   H5          → uni.chooseFile（浏览器文件选择框）
 *   MP-WEIXIN   → uni.chooseMessageFile
 *   App-Android → 原生 Intent(ACTION_GET_CONTENT) 唤起系统文件管理器，
 *                 再把 content:// 流拷贝到应用私有目录（_doc/upload/），返回可直接上传的本地路径
 *   App-iOS     → 系统文档选择器需要原生插件，这里降级为相册/相机（仅图片），并给出提示
 *
 * 返回值：{ path, name, size }；用户取消时 reject 一个 errMsg 含 'cancel' 的错误，
 * 调用方据此静默处理即可（不要弹「上传失败」）。
 *
 * ---- Native.js 踩坑记录（改这里之前务必先看）----
 * 1) plus.android.importClass(实例) 之后才能用 .方法名() 调实例方法。
 *    顺序写反会报 “xxx.moveToFirst is not a function”。
 * 2) 桥接层包装不了「接口」类型的返回值：Channels.newChannel() 返回 ReadableByteChannel（接口），
 *    拿到的直接是 null，后续 importClass(null) 就抛 “Cannot read property '__TYPE__' of null”。
 *    所以这里只用具体类（FileDescriptor / ByteBuffer / File），不碰 Channel 这类接口。
 * 3) 静态方法可以直接 plus.android.invoke('完整类名', '方法名', ...args)，不必先 importClass
 *    （官方文档也建议少用 importClass，它比较吃资源）。
 */

/** 用户取消：errMsg 里带 cancel，和 uni 的取消语义保持一致 */
function cancelError() {
  const err = new Error('chooseFile:fail cancel');
  err.errMsg = 'chooseFile:fail cancel';
  return err;
}

/** 把各端五花八门的失败对象归一化，取消和真错误要能区分开 */
function normalizeFail(err) {
  const msg = (err && (err.errMsg || err.message)) || '';
  if (/cancel/i.test(msg)) return cancelError();
  const error = new Error(msg || 'chooseFile:fail');
  error.errMsg = msg || 'chooseFile:fail';
  return error;
}

/** 去掉路径分隔符等非法字符，避免拷贝时写到别的目录 */
function safeFileName(name, fallback) {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  return cleaned || fallback;
}

// #ifdef H5
function chooseFileH5({ count = 1, extensions = [] } = {}) {
  return new Promise((resolve, reject) => {
    uni.chooseFile({
      count,
      extension: extensions,
      success: (res) => {
        const file = (res.tempFiles || [])[0];
        if (!file) {
          reject(cancelError());
          return;
        }
        resolve({ path: file.path, name: file.name, size: file.size });
      },
      fail: (err) => reject(normalizeFail(err))
    });
  });
}
// #endif

// #ifdef MP-WEIXIN
function chooseFileMp({ count = 1 } = {}) {
  return new Promise((resolve, reject) => {
    uni.chooseMessageFile({
      count,
      type: 'all',
      success: (res) => {
        const file = (res.tempFiles || [])[0];
        if (!file) {
          reject(cancelError());
          return;
        }
        resolve({ path: file.path, name: file.name, size: file.size });
      },
      fail: (err) => reject(normalizeFail(err))
    });
  });
}
// #endif

// #ifdef APP-PLUS
const REQUEST_CODE = 1001;
// onActivityResult 是全局回调，同一时刻只允许开一个选择器
let pendingResolver = null;

/** 静默关闭（流、描述符、游标都走 close） */
function closeQuietly(obj) {
  if (!obj) return;
  try {
    plus.android.invoke(obj, 'close');
  } catch (e) {
    /* 忽略 */
  }
}

/** 取文件大小（字节）；拿不到返回 0 */
function sizeOf(absolutePath) {
  try {
    const file = plus.android.newObject('java.io.File', absolutePath);
    if (!file) return 0;
    const len = plus.android.invoke(file, 'length');
    return typeof len === 'number' ? len : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * 从 content:// 里查文件名（SAF 不直接给路径，只给 Uri）
 *
 * 注意 importClass 必须在 moveToFirst 之前：Cursor 是接口类型，
 * 不导入的话代理对象上没有这些方法（上一版就是这里报 “cursor.moveToFirst is not a function”）。
 * 查不到不算错，交给 MIME 推断兜底。
 */
function queryDisplayName(resolver, uri) {
  let cursor = null;
  try {
    cursor = plus.android.invoke(resolver, 'query', uri, null, null, null, null);
    if (!cursor) return '';
    plus.android.importClass(cursor);
    if (!cursor.moveToFirst()) return '';
    const index = cursor.getColumnIndex('_display_name');
    if (index < 0) return '';
    const name = cursor.getString(index);
    return typeof name === 'string' ? name : '';
  } catch (e) {
    console.warn('[choose-file] 查询文件名失败，改用 MIME 推断', e);
    return '';
  } finally {
    closeQuietly(cursor);
  }
}

/** 由 MIME 推断扩展名（拿不到返回空串） */
function guessExtension(resolver, uri) {
  try {
    const mime = plus.android.invoke(resolver, 'getType', uri);
    if (!mime) return '';
    const map = plus.android.invoke('android.webkit.MimeTypeMap', 'getSingleton');
    if (!map) return '';
    const ext = plus.android.invoke(map, 'getExtensionFromMimeType', mime);
    return ext ? '.' + ext : '';
  } catch (e) {
    return '';
  }
}

/** 文件名兜底：Uri 末段看着像文件名就用它，否则用时间戳 + MIME 扩展名 */
function buildFallbackName(resolver, uri) {
  try {
    const seg = plus.android.invoke(uri, 'getLastPathSegment');
    if (seg && /\.\w{1,8}$/.test(seg)) return seg;
  } catch (e) {
    /* 忽略 */
  }
  return `file_${Date.now()}${guessExtension(resolver, uri)}`;
}

/** 确保 _doc/upload/ 存在 */
function ensureUploadDir() {
  return new Promise((resolve, reject) => {
    plus.io.resolveLocalFileSystemURL(
      '_doc/',
      (root) => {
        root.getDirectory(
          'upload',
          { create: true, exclusive: false },
          () => resolve('_doc/upload/'),
          (err) => reject(err)
        );
      },
      (err) => reject(err)
    );
  });
}

/**
 * 方案一（Android 10+）：走 FileDescriptor 让内核直接拷
 * android.os.FileUtils.copy(FileDescriptor, FileDescriptor) 是 API 29 起公开的静态方法，
 * 全程在 Java 侧完成，不用在 JS 里搬字节，也不涉及接口类型。
 */
function copyByFileDescriptor(resolver, uri, absolutePath) {
  const pfd = plus.android.invoke(resolver, 'openFileDescriptor', uri, 'r');
  if (!pfd) throw new Error('openFileDescriptor 返回 null');
  const out = plus.android.newObject('java.io.FileOutputStream', absolutePath);
  if (!out) throw new Error('创建 FileOutputStream 失败');
  try {
    const inFd = plus.android.invoke(pfd, 'getFileDescriptor');
    const outFd = plus.android.invoke(out, 'getFD');
    if (!inFd || !outFd) throw new Error('拿不到 FileDescriptor');
    plus.android.invoke('android.os.FileUtils', 'copy', inFd, outFd);
  } finally {
    closeQuietly(out);
    closeQuietly(pfd);
  }
}

/**
 * 方案二（Android 10+）：同样是 FileUtils，但走「输入流 → 输出流」重载
 * 有些 Provider 不给 FileDescriptor（openFileDescriptor 返回 null），但流是能开的，用这个补位。
 */
function copyByFileUtilsStream(resolver, uri, absolutePath) {
  const input = plus.android.invoke(resolver, 'openInputStream', uri);
  if (!input) throw new Error('openInputStream 返回 null');
  const out = plus.android.newObject('java.io.FileOutputStream', absolutePath);
  if (!out) throw new Error('创建 FileOutputStream 失败');
  try {
    plus.android.invoke('android.os.FileUtils', 'copy', input, out);
    plus.android.invoke(out, 'flush');
  } finally {
    closeQuietly(out);
    closeQuietly(input);
  }
}

/**
 * 方案三（全版本）：ByteBuffer 当缓冲区循环读写
 * ByteBuffer.allocate(n).array() 拿到的就是 Java byte[]，可以当参数传给 read/write，
 * 全程在 Java 侧搬运；比在 JS 里逐字节读快几个数量级。
 */
function copyByByteBuffer(resolver, uri, absolutePath) {
  const input = plus.android.invoke(resolver, 'openInputStream', uri);
  if (!input) throw new Error('openInputStream 返回 null');
  const out = plus.android.newObject('java.io.FileOutputStream', absolutePath);
  if (!out) throw new Error('创建 FileOutputStream 失败');
  try {
    const buffer = plus.android.invoke('java.nio.ByteBuffer', 'allocate', 64 * 1024);
    if (!buffer) throw new Error('分配缓冲区失败');
    const bytes = plus.android.invoke(buffer, 'array');
    if (!bytes) throw new Error('拿不到 byte[]');

    let read = 0;
    let total = 0;
    do {
      read = plus.android.invoke(input, 'read', bytes);
      if (read > 0) {
        plus.android.invoke(out, 'write', bytes, 0, read);
        total += read;
      }
    } while (read > 0);
    plus.android.invoke(out, 'flush');
    return total;
  } finally {
    closeQuietly(out);
    closeQuietly(input);
  }
}

/**
 * 方案四（最后兜底）：单字节 read() 循环
 * 没有缓冲区也能跑，但每次 read 都是一次跨桥调用，只适合小文件，
 * 所以设了 2MB 上限，超了直接报错让用户换方案一/二（正常机型不会走到这里）。
 */
function copyBySingleByte(resolver, uri, absolutePath) {
  const LIMIT = 2 * 1024 * 1024;
  const input = plus.android.invoke(resolver, 'openInputStream', uri);
  if (!input) throw new Error('openInputStream 返回 null');
  const out = plus.android.newObject('java.io.FileOutputStream', absolutePath);
  if (!out) throw new Error('创建 FileOutputStream 失败');
  try {
    let value = 0;
    let total = 0;
    do {
      value = plus.android.invoke(input, 'read');
      if (value > -1) {
        plus.android.invoke(out, 'write', value);
        total += 1;
        if (total > LIMIT) throw new Error('文件超过 2MB，当前设备不支持快速拷贝');
      }
    } while (value > -1);
    plus.android.invoke(out, 'flush');
    return total;
  } finally {
    closeQuietly(out);
    closeQuietly(input);
  }
}

/**
 * 把 content:// 的输入流拷贝到应用私有目录，返回可直接上传的本地路径
 *
 * 为什么要拷贝：系统文件管理器只给一个 content:// Uri（SAF），
 * 而 uni.uploadFile 只认本地文件路径，所以必须先落到 _doc/upload/ 下。
 *
 * 四种拷贝方案依次尝试，任一成功即返回；全都失败才抛错（错误信息里带上每一步的原因）。
 */
function copyContentUriToLocal(resolver, uri, displayName) {
  const name = safeFileName(displayName, buildFallbackName(resolver, uri));
  const relativePath = '_doc/upload/' + name;
  const absolutePath = plus.io.convertLocalFileSystemURL(relativePath);

  // 先删掉同名残留：上一次拷贝失败会留下一个 0 字节或半截文件，
  // 不删的话「按文件大小判断是否成功」会被旧文件骗过去，上传上去是坏数据
  try {
    const stale = plus.android.newObject('java.io.File', absolutePath);
    if (stale) plus.android.invoke(stale, 'delete');
  } catch (e) {
    /* 删不掉也无所谓，下面的 FileOutputStream 会覆盖 */
  }

  const strategies = [
    { label: 'FileDescriptor', run: () => copyByFileDescriptor(resolver, uri, absolutePath) },
    { label: 'FileUtils 流拷贝', run: () => copyByFileUtilsStream(resolver, uri, absolutePath) },
    { label: 'ByteBuffer', run: () => copyByByteBuffer(resolver, uri, absolutePath) },
    { label: '单字节', run: () => copyBySingleByte(resolver, uri, absolutePath) }
  ];

  const failures = [];
  for (const strategy of strategies) {
    try {
      const written = strategy.run();
      const size = sizeOf(absolutePath) || (typeof written === 'number' ? written : 0);
      if (size > 0) {
        // 第一种方案是预期路径，不必刷日志；回退到后面几种时打出来，方便定位机型差异
        if (strategy.label !== 'FileDescriptor') {
          console.log(`[choose-file] 使用「${strategy.label}」方案完成拷贝`);
        }
        return { path: relativePath, name, size, absolutePath };
      }
      failures.push(`${strategy.label}: 没有写入任何数据`);
    } catch (e) {
      const reason = (e && e.message) || String(e);
      failures.push(`${strategy.label}: ${reason}`);
      console.warn(`[choose-file] 「${strategy.label}」拷贝失败，尝试下一种方案`, e);
    }
  }

  throw new Error('读取所选文件失败（' + failures.join('；') + '）');
}

/**
 * Android：唤起系统文件管理器
 * 说明：ACTION_GET_CONTENT + CATEGORY_OPENABLE 不需要申请存储权限（SAF 会临时授权该 Uri），
 * Android 13+ 同样适用，比老的 READ_EXTERNAL_STORAGE 方案省事也更稳。
 */
function chooseFileAndroid({ count = 1 } = {}) {
  return new Promise((resolve, reject) => {
    if (pendingResolver) {
      reject(new Error('已有一个文件选择器处于打开状态'));
      return;
    }

    let main;
    try {
      main = plus.android.runtimeMainActivity();
      // 不 importClass 的话，实例方法在部分基座上取不到
      plus.android.importClass(main);
    } catch (e) {
      reject(new Error('无法获取 Activity，App 端原生能力不可用：' + (e && e.message)));
      return;
    }

    const Intent = plus.android.importClass('android.content.Intent');
    if (!Intent) {
      reject(new Error('导入 android.content.Intent 失败'));
      return;
    }
    const intent = new Intent(Intent.ACTION_GET_CONTENT);
    intent.setType('*/*');
    intent.addCategory(Intent.CATEGORY_OPENABLE);
    if (count > 1) {
      intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
    }

    // 保存并接管 onActivityResult：拿回结果后必须还原，
    // 否则会顶掉 5+ runtime 自己注册的回调（相机、扫码等都会失效）
    const previousHandler = main.onActivityResult;
    pendingResolver = { resolve, reject };

    const restore = () => {
      pendingResolver = null;
      try {
        // 原来是 undefined 就置 null（而不是 undefined），确保桥接层认为回调已撤销
        main.onActivityResult = typeof previousHandler === 'function' ? previousHandler : null;
      } catch (e) {
        console.warn('[choose-file] 还原 onActivityResult 失败', e);
      }
    };

    main.onActivityResult = function (requestCode, resultCode, data) {
      if (requestCode !== REQUEST_CODE) {
        if (typeof previousHandler === 'function') {
          return previousHandler.apply(main, arguments);
        }
        return;
      }

      const current = pendingResolver;
      restore();
      if (!current) return;

      // RESULT_OK = -1
      if (resultCode !== -1 || !data) {
        current.reject(cancelError());
        return;
      }

      try {
        plus.android.importClass(data);
        const uri = data.getData();
        if (!uri) {
          current.reject(new Error('没有拿到所选文件的 Uri'));
          return;
        }

        const resolver = plus.android.invoke(main, 'getContentResolver');
        if (!resolver) {
          current.reject(new Error('拿不到 ContentResolver'));
          return;
        }

        const displayName = queryDisplayName(resolver, uri);

        ensureUploadDir()
          .then(() => {
            const file = copyContentUriToLocal(resolver, uri, displayName);
            console.log('[choose-file] 已拷贝到本地', file.absolutePath, file.size + ' 字节');
            current.resolve({ path: file.path, name: file.name, size: file.size });
          })
          .catch((err) => {
            console.error('[choose-file] 拷贝所选文件失败', err);
            current.reject(new Error((err && (err.message || err.errMsg)) || '读取所选文件失败'));
          });
      } catch (e) {
        console.error('[choose-file] 处理选择结果异常', e);
        current.reject(new Error('处理所选文件时出错：' + (e && e.message)));
      }
    };

    try {
      main.startActivityForResult(intent, REQUEST_CODE);
    } catch (e) {
      restore();
      reject(new Error('无法唤起系统文件管理器：' + (e && e.message)));
    }
  });
}

/**
 * iOS：uni-app 没有内置的文档选择器 API，需要原生插件（UIDocumentPickerViewController）。
 * 这里先降级为「相册/相机」，至少图片附件可用，并明确告知用户当前限制。
 */
function chooseFileIos({ count = 1 } = {}) {
  return new Promise((resolve, reject) => {
    uni.showToast({ title: 'iOS 暂仅支持图片附件', icon: 'none' });
    uni.chooseImage({
      count,
      sizeType: ['compressed'],
      sourceType: ['album', 'camera'],
      success: (res) => {
        const paths = res.tempFilePaths || [];
        if (!paths.length) {
          reject(cancelError());
          return;
        }
        const tempFiles = res.tempFiles || [];
        resolve({
          path: paths[0],
          name: (tempFiles[0] && tempFiles[0].name) || `image_${Date.now()}.jpg`,
          size: (tempFiles[0] && tempFiles[0].size) || 0
        });
      },
      fail: (err) => reject(normalizeFail(err))
    });
  });
}

function chooseFileApp(options = {}) {
  const isAndroid = plus.os.name === 'Android';
  return isAndroid ? chooseFileAndroid(options) : chooseFileIos(options);
}
// #endif

/**
 * 选择单个文件（对外统一入口）
 * @param {{ count?: number, extensions?: string[] }} [options]
 *        extensions 仅 H5 生效（如 ['.pdf', '.docx']）；App 端系统选择器统一放开所有类型
 * @returns {Promise<{path: string, name: string, size: number}>}
 */
export function chooseFileForUpload(options = {}) {
  // #ifdef H5
  return chooseFileH5(options);
  // #endif

  // #ifdef MP-WEIXIN
  return chooseFileMp(options);
  // #endif

  // #ifdef APP-PLUS
  return chooseFileApp(options);
  // #endif
}

/** 判断一个错误是否是「用户取消」 */
export function isChooseCancel(err) {
  const msg = (err && (err.errMsg || err.message)) || '';
  return /cancel/i.test(msg);
}

/**
 * 上传完成后清理 App 端拷贝出来的临时文件
 * H5 / 小程序没有拷贝这一步，调用是空操作；传进来的不是 _doc/upload/ 下的路径也会被忽略，
 * 避免误删用户文件。
 * @param {string} path chooseFileForUpload 返回的 path
 */
export function cleanupChosenFile(path) {
  // #ifdef APP-PLUS
  if (!path || String(path).indexOf('_doc/upload/') !== 0) return;
  plus.io.resolveLocalFileSystemURL(
    path,
    (entry) => {
      try {
        entry.remove(
          () => {},
          () => {}
        );
      } catch (e) {
        /* 删不掉就算了，不影响主流程 */
      }
    },
    () => {}
  );
  // #endif
}
