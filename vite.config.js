import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pagesで公開するときのURLの階層を指定する
  base: '/BattleCatsSeedAnalyzer/',

  devtools: {
    // 開発中だけDevToolsを有効にする
    apply: 'serve',
  },
})
