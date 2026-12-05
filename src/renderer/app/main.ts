import { createApp } from 'vue';
import App from './App.vue';
import { getLang, t } from './core/i18n';
import { setTranslate } from './core/translate';
import './styles/tokens.css';
import './styles/base.css';

// 内核模块（core/*）不直接 import 语言包（node --test 走不了 JSON import），
// 它们从 core/translate.ts 取词。启动时把语言包的 t 装进去 —— 装在 mount 之前，
// 第一次渲染拿到的就是当前语言的文案。
setTranslate(t, getLang);

createApp(App).mount('#lanyue-app');