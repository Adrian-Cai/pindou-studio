import { buildShareCoverUrl } from '../../config/api'

Page({
  onShareAppMessage() {
    return {
      title: '一起把灵感做成拼豆作品',
      path: '/pages/home/index',
      imageUrl: buildShareCoverUrl('home'),
    }
  },

  onShareTimeline() {
    return {
      title: '一起把灵感做成拼豆作品',
    }
  },
})
