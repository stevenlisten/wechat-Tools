# AGENTS.md

## Cursor Cloud specific instructions

### Project overview

This is a **WeChat Mini Program (微信小程序)** for BLE smart parking lock management (科瑞呐/KRN). The source code is located at `miniprogram-6 6-功能完整/miniprogram-6/`. The project has no npm dependencies — all utility code (MD5, AES-ECB) is vendored in `utils/`.

### Running the application

The Mini Program **cannot run on a headless Linux VM**. It requires **WeChat DevTools (微信开发者工具)** on Windows or macOS. BLE features additionally require a physical mobile device with Bluetooth. AppID: `wxc16d217c4e4d1569`.

To preview the UI prototype without WeChat DevTools:
```
npx http-server "miniprogram-6 6-功能完整/miniprogram-6" -p 8080 -c-1
```
Then open `http://localhost:8080/prototype/index.html` in Chrome.

### Linting

```
npm run lint
```
Uses ESLint v8 configured at `.eslintrc.json` with WeChat Mini Program globals (`wx`, `App`, `Page`, `Component`, etc.). Expects 0 errors; existing 3 warnings are pre-existing unused variable warnings in `pages/index/index.js` and `pages/monitor/monitor.js`.

### Testing

No automated test framework is configured. Validation options:
- `npm run lint` — ESLint checks on all JS files
- `node -c <file>` — syntax-check individual JS files
- JSON config validation: `node -e "JSON.parse(require('fs').readFileSync('<file>','utf8'))"`

### Key gotchas

- The project directory name contains spaces: `miniprogram-6 6-功能完整/miniprogram-6/`. Always quote paths.
- Login is mocked (`setTimeout` redirect); no backend auth server exists.
- The `utils/protocol.js` uses CommonJS `require()` which is valid in the WeChat Mini Program runtime.
