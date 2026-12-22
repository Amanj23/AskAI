import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { createHttpApi } from './api.ts';
import { useChatStore } from './stores/chat.ts';
import './styles.css';

const params = new URLSearchParams(window.location.search);
const mock = params.get('mock') === '1';
// The canned replies are a separate chunk, only fetched in demo mode.
const api = mock
  ? (await import('./mock.ts')).createMockApi({ scenario: params.get('scenario') })
  : createHttpApi();

const pinia = createPinia();
const app = createApp(App, { mock }).use(pinia);
useChatStore(pinia).connect(api);
app.mount('#app');
