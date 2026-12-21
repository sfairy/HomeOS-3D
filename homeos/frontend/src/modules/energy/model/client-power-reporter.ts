/** 客户端能耗上报器的惰性挂载体：App 认证后按需异步加载，卸载即停止上报。 */
import { defineComponent } from 'vue'
import { useClientPowerReporter } from '../composables/use-client-power-reporter'

export default defineComponent({
  name: 'ClientPowerReporter',
  setup() {
    useClientPowerReporter()
    return () => null
  },
})
