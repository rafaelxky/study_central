import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const BACKEND_URL = 'http://127.0.0.1:3001'
const DEV_USER = { username: 'dev', email: 'dev@studyspace.test', password: 'studyspace-dev' }

function postAuth(path: 'login' | 'register') {
  return fetch(`${BACKEND_URL}/api/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(DEV_USER),
  })
}

// When the app checks its session on load and has none, signs it in to a local dev account,
// creating it if needed. A valid session for any account is left alone.
// Only active on the dev server, and only when run_frontend.sh sets DEV_AUTO_LOGIN=1.
function devAutoLogin(): Plugin {
  return {
    name: 'dev-auto-login',
    apply: 'serve',
    configureServer(server) {
      if (process.env.DEV_AUTO_LOGIN !== '1') return

      server.middlewares.use('/api/auth/me', async (req, res, next) => {
        try {
          const session = await fetch(`${BACKEND_URL}/api/auth/me`, {
            headers: { cookie: req.headers.cookie ?? '' },
          })
          const { user } = await session.json() as { user: object | null }
          if (user) return next()

          let response = await postAuth('login')
          if (response.status === 401) response = await postAuth('register')
          // Another request created the account in the meantime.
          if (response.status === 409) response = await postAuth('login')
          const body = await response.text()
          if (!response.ok) throw new Error(body)
          res.setHeader('Set-Cookie', response.headers.getSetCookie())
          res.setHeader('Content-Type', 'application/json')
          res.end(body)
        } catch (error) {
          server.config.logger.warn(
            `Dev auto-login failed; reload the page once the backend is running. ${String(error)}`,
          )
          next()
        }
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), devAutoLogin()],
  server: {
    proxy: {
      '/api': BACKEND_URL,
    },
  },
})
