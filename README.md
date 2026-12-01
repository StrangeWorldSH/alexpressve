<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/f7494794-9142-4f1d-b2fa-6e8143272702

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Configuración de pagos

En el entorno de secretos del servidor configura `ADMIN_PAYMENT_ACCESS_KEY` con la clave privada de administración de pagos. No la declares con prefijo `VITE_` ni la incluyas en archivos del frontend. La cuenta debe tener además `es_administrador: true` en su documento de Firebase. Desde el panel Administrador > Métodos de pago se pueden activar y editar Pago móvil y Transferencia; los datos se muestran públicamente en los formularios de pedido.
