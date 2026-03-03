export default {
  server: {
    proxy: {
      '/api/nmdb': {
        target: 'https://www.nmdb.eu',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/nmdb/, '/nest'),
        secure: true,
      },
    },
  },
};
