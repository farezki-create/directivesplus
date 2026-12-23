
const express = require('express');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
const PORT = process.env.PORT || 8080;
const DIST_DIR = path.join(__dirname, 'dist');
const INDEX_FILE = path.join(DIST_DIR, 'index.html');
const isProduction = process.env.NODE_ENV === 'production';

// Derrière le routeur Scalingo : sans cela req.ip est l'adresse du routeur
// et tous les visiteurs partagent le même compteur de rate limit.
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Headers de sécurité (Helmet d'abord, puis nos valeurs qui font foi)
app.use(helmet({
  contentSecurityPolicy: false, // CSP gérée ci-dessous
  hsts: isProduction
}));

const securityHeaders = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://js.stripe.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https://*.supabase.co",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.stripe.com",
    // Aperçu des PDF (data: / blob:) dans une iframe
    "frame-src 'self' data: blob: https://*.supabase.co https://js.stripe.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'"
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=()'
};

app.use((req, res, next) => {
  Object.entries(securityHeaders).forEach(([header, value]) => {
    res.setHeader(header, value);
  });
  next();
});

// Health check Scalingo : avant le rate limit, jamais limité
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    timestamp: new Date().toISOString()
  });
});

// Fichiers statiques : hors rate limit. Les assets Vite sont hashés,
// donc cache long ; index.html n'est jamais mis en cache.
app.use('/assets', express.static(path.join(DIST_DIR, 'assets'), {
  maxAge: '1y',
  immutable: true,
  fallthrough: false
}));

app.use(express.static(DIST_DIR, {
  index: false,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// Rate limit uniquement sur les navigations (rendu de index.html)
const pageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: {
    error: 'Trop de requêtes, veuillez réessayer plus tard.',
    code: 'RATE_LIMIT_EXCEEDED'
  },
  standardHeaders: true,
  legacyHeaders: false
});

// SPA : toutes les autres routes renvoient index.html
app.get('*', pageLimiter, (req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(INDEX_FILE, (error) => {
    if (error) next(error);
  });
});

// Gestionnaire d'erreur global (un asset absent renvoie 404, pas index.html)
app.use((error, req, res, next) => {
  const status = error.status === 404 || error.statusCode === 404 ? 404 : 500;
  if (status === 500) {
    console.error('Erreur serveur:', error);
  }
  res.status(status).json({
    error: status === 404 ? 'Ressource introuvable' : 'Erreur interne du serveur',
    timestamp: new Date().toISOString()
  });
});

if (!fs.existsSync(INDEX_FILE)) {
  console.error('dist/index.html introuvable : lancer `npm run build` avant de démarrer.');
  process.exit(1);
}

app.listen(PORT, () => {
  console.log(`Serveur démarré sur le port ${PORT} (mode ${process.env.NODE_ENV || 'development'})`);
});
