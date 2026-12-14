window.OUTFIT_DATA = {
  rules: [
    '上衣选合身或微宽松，肩线落在肩点；减重期留一点余量，体重降下来还能穿。',
    '外套长度过腰线 5–10 cm，别选短款，短款会把腰线抬高。',
    '裤子选直筒或微锥，裤脚盖住鞋面一半；避开紧身和过阔。',
    '颜色上深下浅或同色系；上装用 V 领、开领或拉开拉链，脖子显得长。',
    '面料挑有垂坠感的（羊毛混纺、精纺棉、斜纹），避开过薄贴身针织。',
    '预算优先给外套和鞋，这两件决定整体观感。'
  ],
  occasions: [
    { id: 'work', name: '通勤', desc: '办公室、客户来访、不想太正式的日子。' },
    { id: 'date', name: '约会', desc: '晚餐、看展、见面想留个好印象。' },
    { id: 'weekend', name: '周末', desc: '逛街、朋友聚会、随便出门。' },
    { id: 'sport', name: '运动', desc: '跑步、健身、球类，减脂期穿着要舒服。' },
    { id: 'travel', name: '旅行', desc: '城市漫游和户外轻装，行李要省。' },
    { id: 'formal', name: '正式', desc: '婚礼、晚宴、演讲。' }
  ],
  looks: [
    {
      id: 'work-a',
      occasion: 'work',
      title: '深灰西装 + 浅蓝衬衫',
      summary: '稳妥的办公室基本款，开会见客户都不出错。',
      why: [
        '深灰外套配浅蓝衬衫，上深下浅，视觉重心在上半身。',
        '西装外套选合身两粒扣，肩线自然，不贴身。'
      ],
      items: [
        { slot: '外套', name: '深灰色羊毛混纺西装外套', fit: '合身、单排两粒扣', keyword: '男 深灰色 羊毛混纺 西装外套 合身', price: [800, 1500] },
        { slot: '上衣', name: '浅蓝色牛津纺衬衫', fit: '合身、硬挺有型', keyword: '男 浅蓝色 牛津纺 衬衫 合身', price: [200, 400] },
        { slot: '下装', name: '深灰色西装裤', fit: '直筒、垂坠', keyword: '男 深灰色 西装裤 直筒', price: [300, 600] },
        { slot: '鞋', name: '黑色德比鞋', fit: '圆头、软底', keyword: '男 黑色 德比鞋 皮鞋', price: [600, 1200] },
        { slot: '配饰', name: '黑色针扣皮带', fit: '宽 3.5 cm', keyword: '男 黑色 针扣 皮带', price: [200, 400] }
      ]
    },
    {
      id: 'work-b',
      occasion: 'work',
      title: '卡其风衣 + 白 T',
      summary: '商务休闲，天气凉一点的通勤日。',
      why: [
        '过膝长风衣拉长身形，180 cm 穿得住，不会压个子。',
        '内搭白 T 拉开领口，脖子显长，整体不闷。'
      ],
      items: [
        { slot: '外套', name: '卡其色长款风衣', fit: '过膝、微宽松', keyword: '男 卡其色 长款 风衣', price: [900, 1600] },
        { slot: '上衣', name: '白色重磅 T 恤', fit: '微宽松、不透', keyword: '男 白色 重磅 T恤 微宽松', price: [150, 300] },
        { slot: '下装', name: '深蓝色直筒牛仔裤', fit: '直筒、无破洞', keyword: '男 深蓝色 直筒 牛仔裤 无破洞', price: [300, 600] },
        { slot: '鞋', name: '棕色乐福鞋', fit: '便鞋、软皮', keyword: '男 棕色 乐福鞋', price: [600, 1200] },
        { slot: '配饰', name: '深棕色皮带', fit: '宽 3.5 cm', keyword: '男 深棕色 皮带', price: [200, 400] }
      ]
    },
    {
      id: 'date-a',
      occasion: 'date',
      title: '黑色皮夹克 + 灰色亨利领',
      summary: '利落有型，晚餐或看展都合适。',
      why: [
        '哑光皮夹克不反光，质感比亮面更耐看。',
        '亨利领带三粒扣，领口自然打开，脸显得更立体。'
      ],
      items: [
        { slot: '外套', name: '黑色皮夹克', fit: '合身、哑光', keyword: '男 黑色 皮夹克 合身 哑光', price: [1200, 2000] },
        { slot: '上衣', name: '灰色亨利领长袖 T 恤', fit: '合身、纯棉', keyword: '男 灰色 亨利领 长袖 T恤', price: [200, 400] },
        { slot: '下装', name: '黑色直筒牛仔裤', fit: '直筒、无破洞', keyword: '男 黑色 直筒 牛仔裤', price: [300, 600] },
        { slot: '鞋', name: '白色皮面小白鞋', fit: '平底、皮面', keyword: '男 白色 皮面 小白鞋', price: [400, 800] }
      ]
    },
    {
      id: 'date-b',
      occasion: 'date',
      title: '燕麦色针织开衫 + 白 T',
      summary: '温和干净，适合安静的咖啡馆和散步。',
      why: [
        'V 领开衫拉长颈部线条，肩宽不会被放大。',
        '燕麦配米色，同色系过渡，整体柔和不杂乱。'
      ],
      items: [
        { slot: '外套', name: '燕麦色 V 领针织开衫', fit: '合身、细针织', keyword: '男 燕麦色 V领 针织开衫', price: [400, 800] },
        { slot: '上衣', name: '白色纯棉 T 恤', fit: '合身', keyword: '男 白色 纯棉 T恤', price: [150, 300] },
        { slot: '下装', name: '米色斜纹休闲裤', fit: '微锥、垂坠', keyword: '男 米色 斜纹 休闲裤 微锥', price: [300, 600] },
        { slot: '鞋', name: '棕色绒面沙漠靴', fit: '短靴、绒面', keyword: '男 棕色 绒面 沙漠靴', price: [800, 1400] }
      ]
    },
    {
      id: 'weekend-a',
      occasion: 'weekend',
      title: '牛仔外套 + 灰色连帽卫衣',
      summary: '轻松日常，套上就能出门。',
      why: [
        '牛仔外套敞开穿，内搭卫衣形成纵向线条，不显壮。',
        '灰色卫衣选微宽松，减重期穿着舒服。'
      ],
      items: [
        { slot: '外套', name: '深蓝色牛仔外套', fit: '合身、硬挺', keyword: '男 深蓝色 牛仔外套 合身', price: [500, 900] },
        { slot: '上衣', name: '灰色连帽卫衣', fit: '微宽松', keyword: '男 灰色 连帽卫衣 微宽松', price: [300, 600] },
        { slot: '下装', name: '卡其色工装裤', fit: '直筒、不过宽', keyword: '男 卡其色 工装裤 直筒', price: [300, 600] },
        { slot: '鞋', name: '白色板鞋', fit: '平底、皮革拼接', keyword: '男 白色 板鞋', price: [400, 800] }
      ]
    },
    {
      id: 'weekend-b',
      occasion: 'weekend',
      title: '军绿飞行员夹克 + 条纹 T',
      summary: '街头一点，朋友聚会不撞款。',
      why: [
        '飞行员夹克长度过腰线，袖笼留余量，肩背活动自如。',
        '条纹 T 选细条纹，避免横向放大上半身。'
      ],
      items: [
        { slot: '外套', name: '军绿色飞行员夹克', fit: '合身、不过短', keyword: '男 军绿色 飞行员夹克', price: [800, 1400] },
        { slot: '上衣', name: '黑白细条纹 T 恤', fit: '合身', keyword: '男 黑白 细条纹 T恤', price: [150, 300] },
        { slot: '下装', name: '黑色直筒休闲裤', fit: '直筒', keyword: '男 黑色 直筒 休闲裤', price: [300, 600] },
        { slot: '鞋', name: '灰色休闲跑鞋', fit: '缓震、网面', keyword: '男 灰色 休闲 跑鞋', price: [500, 900] }
      ]
    },
    {
      id: 'sport-a',
      occasion: 'sport',
      title: '速干外套 + 运动短裤',
      summary: '跑步和健身，兼顾减脂期的舒适度。',
      why: [
        '防风外套只在运动前后穿，出了汗不贴身。',
        '短裤选及膝上方 5 cm，腿显得更长。'
      ],
      items: [
        { slot: '外套', name: '黑色防风速干外套', fit: '合身、透气', keyword: '男 黑色 防风 速干 外套', price: [400, 800] },
        { slot: '上衣', name: '灰色速干短袖', fit: '合身、导汗', keyword: '男 灰色 速干 短袖 T恤', price: [150, 300] },
        { slot: '下装', name: '黑色运动短裤', fit: '及膝上方', keyword: '男 黑色 运动短裤', price: [200, 400] },
        { slot: '鞋', name: '缓震跑鞋', fit: '支撑型', keyword: '男 缓震 跑鞋', price: [600, 1200] }
      ]
    },
    {
      id: 'sport-b',
      occasion: 'sport',
      title: '连帽运动卫衣 + 束脚裤',
      summary: '训练和通勤两用，进出健身房不用换装。',
      why: [
        '藏青色显瘦，比纯黑更有层次。',
        '束脚裤收住裤脚，利落不拖沓。'
      ],
      items: [
        { slot: '外套', name: '藏青色连帽运动卫衣', fit: '微宽松', keyword: '男 藏青色 连帽 运动卫衣', price: [400, 800] },
        { slot: '上衣', name: '白色速干长袖', fit: '合身', keyword: '男 白色 速干 长袖', price: [200, 400] },
        { slot: '下装', name: '黑色束脚运动裤', fit: '束脚、不过紧', keyword: '男 黑色 束脚 运动裤', price: [300, 600] },
        { slot: '鞋', name: '白色综合训练鞋', fit: '稳定支撑', keyword: '男 白色 综合训练鞋', price: [600, 1000] }
      ]
    },
    {
      id: 'travel-a',
      occasion: 'travel',
      title: '三合一冲锋衣 + 抓绒',
      summary: '户外轻装，一件外套应付温差和小雨。',
      why: [
        '深色冲锋衣耐脏，拍照也不显臃肿。',
        '抓绒内胆可拆，行李里少带一件。'
      ],
      items: [
        { slot: '外套', name: '深色三合一防风冲锋衣', fit: '合身、可拆内胆', keyword: '男 三合一 防风 冲锋衣 深色', price: [800, 1500] },
        { slot: '上衣', name: '灰色抓绒衣', fit: '合身', keyword: '男 灰色 抓绒衣', price: [300, 600] },
        { slot: '下装', name: '黑色速干长裤', fit: '直筒、弹力', keyword: '男 黑色 速干 长裤', price: [300, 600] },
        { slot: '鞋', name: '防水徒步鞋', fit: '防滑、中帮', keyword: '男 防水 徒步鞋', price: [800, 1500] }
      ]
    },
    {
      id: 'travel-b',
      occasion: 'travel',
      title: '亚麻衬衫 + 休闲短裤',
      summary: '城市漫游，透气好走路。',
      why: [
        '亚麻衬衫宽松不贴身，热天也不显汗。',
        '及膝短裤配帆布鞋，腿部线条干净。'
      ],
      items: [
        { slot: '上衣', name: '白色亚麻衬衫', fit: '宽松、透气', keyword: '男 白色 亚麻 衬衫 宽松', price: [300, 600] },
        { slot: '下装', name: '卡其色休闲短裤', fit: '及膝', keyword: '男 卡其色 休闲短裤 及膝', price: [300, 600] },
        { slot: '鞋', name: '棕色帆布鞋', fit: '低帮', keyword: '男 棕色 帆布鞋', price: [300, 600] },
        { slot: '配饰', name: '尼龙单肩托特包', fit: '大容量', keyword: '男 尼龙 托特包 单肩', price: [300, 600] }
      ]
    },
    {
      id: 'formal-a',
      occasion: 'formal',
      title: '藏青西装套装',
      summary: '婚礼、晚宴、演讲都稳。',
      why: [
        '藏青比纯黑柔和，白天和室内灯光下都好看。',
        '套装上下同色，纵向延伸，身形更修长。'
      ],
      items: [
        { slot: '外套', name: '藏青色羊毛西装外套', fit: '合身、两粒扣', keyword: '男 藏青色 羊毛 西装外套', price: [1200, 2000] },
        { slot: '上衣', name: '白色正装衬衫', fit: '合身、免烫', keyword: '男 白色 正装 衬衫', price: [300, 600] },
        { slot: '下装', name: '藏青色西装裤', fit: '直筒', keyword: '男 藏青色 西装裤', price: [500, 900] },
        { slot: '鞋', name: '黑色牛津鞋', fit: '正装皮鞋', keyword: '男 黑色 牛津鞋', price: [800, 1500] },
        { slot: '配饰', name: '深蓝色领带', fit: '窄版 6 cm', keyword: '男 深蓝色 领带 窄版', price: [200, 400] }
      ]
    },
    {
      id: 'formal-b',
      occasion: 'formal',
      title: '黑色大衣 + 高领毛衣',
      summary: '秋冬正式场合，保暖又不臃肿。',
      why: [
        '过膝大衣拉长比例，180 cm 穿起来有分量。',
        '高领选合身不紧的，领口留一指空隙。'
      ],
      items: [
        { slot: '外套', name: '黑色羊毛大衣', fit: '过膝、合身', keyword: '男 黑色 羊毛 大衣 过膝', price: [1500, 2000] },
        { slot: '上衣', name: '深灰色高领毛衣', fit: '合身不紧', keyword: '男 深灰色 高领 毛衣', price: [400, 800] },
        { slot: '下装', name: '黑色西装裤', fit: '直筒', keyword: '男 黑色 西装裤', price: [500, 900] },
        { slot: '鞋', name: '黑色切尔西靴', fit: '短靴、皮革', keyword: '男 黑色 切尔西靴', price: [900, 1500] }
      ]
    }
  ]
};
