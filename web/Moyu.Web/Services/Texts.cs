using Moyu.Core.Rooms;
using Moyu.Core.Play;
using Moyu.Core.Scene;

namespace Moyu.Web.Services;

/// <summary>
/// 玩家看得到的整句文字，按《文案交接 v0.1/03 B0-B1界面文案定稿》原样接入（B0 Q5、B1 Q13 答复），注释里是定稿 ID。
/// 短的按钮名、页签名直接写在组件里，同样照定稿。内核只认内部 ID，换文案只改这里和组件。
/// </summary>
public static class Texts
{
    // ---- 6 种鱼（定稿 §8） ----

    public static string FishName(string speciesId) => speciesId switch
    {
        "TMP_F001" => "银白小鱼",
        "TMP_F002" => "青圆点鱼",
        "TMP_F003" => "金扇尾鱼",
        "TMP_F101" => "荷叶尾鱼",
        "TMP_F201" => "蓝纹长鱼",
        "TMP_F301" => "云纹大鱼",
        _ => speciesId,
    };

    public static string FishDescription(string speciesId) => speciesId switch
    {
        "TMP_F001" => "银白的细身小鱼，摆着短短的圆尾。",
        "TMP_F002" => "青绿的圆身上，留着一枚醒目的大圆点。",
        "TMP_F003" => "淡金的修长鱼身，拖着宽宽的扇形尾巴。",
        "TMP_F101" => "尾巴像一片小叶子，鳍尖透着柔粉色。",
        "TMP_F201" => "青蓝色的断纹，沿着修长的鱼身排开。",
        "TMP_F301" => "厚厚的鱼身和大尾巴上，浮着奶黄色的云纹。",
        _ => "",
    };

    // ---- 角色与外观（《文案交接 v0.1/06 Q31与Q34界面及外观文案定稿》Q34 部分，2026-12-18 定稿） ----

    /// <summary>外观显示名（Q34 定稿"默认穿戴"和"90 件可抽单品"，按 ID 逐字）。</summary>
    public static string SkinName(string skinId) => skinId switch
    {
        "BASE_HAT" => "无头饰",
        "BASE_CLOTH" => "原本模样",
        "BASE_ROD" => "基础鱼竿",
        "HAT_white-dawn" => "麦穗软包巾",
        "CLOTH_white-dawn" => "晨耕褶纹罩衫",
        "ROD_white-dawn" => "白桦晨钓竿",
        "HAT_white-knit" => "炭栗绒球帽",
        "CLOTH_white-knit" => "火塘费尔岛毛衫",
        "ROD_white-knit" => "烟棕木把竿",
        "HAT_white-ferry" => "南风长后檐",
        "CLOTH_white-ferry" => "渡头油布长衣",
        "ROD_white-ferry" => "芦梗轻木竿",
        "HAT_white-market" => "砂锅店折厨帽",
        "CLOTH_white-market" => "豆汤交叉围裙",
        "ROD_white-market" => "细麻旧木竿",
        "HAT_white-birch" => "刨花护目镜",
        "CLOTH_white-birch" => "刨木背带工装",
        "ROD_white-birch" => "楔纹练习竿",
        "HAT_white-linen" => "盐白平顶草帽",
        "CLOTH_white-linen" => "蓝边水手领衫",
        "ROD_white-linen" => "蒲草细柄竿",
        "HAT_green-frog" => "蛙眼泳盔",
        "CLOTH_green-frog" => "荷叶侧扣救生衣",
        "ROD_green-frog" => "莲脉听雨",
        "HAT_green-orange" => "橘叶斜贝雷",
        "CLOTH_green-orange" => "柑橘采果裙",
        "ROD_green-orange" => "柑枝打潮",
        "HAT_green-ginkgo" => "卷叶钟形帽",
        "CLOTH_green-ginkgo" => "秋汀大袖短襦",
        "ROD_green-ginkgo" => "金扇叶骨",
        "HAT_green-courier" => "蜜苔双翼盔",
        "CLOTH_green-courier" => "水路邮差斜挎袋",
        "ROD_green-courier" => "河驿折尺",
        "HAT_green-tea" => "结绳茶布额带",
        "CLOTH_green-tea" => "茶焙斜门窄袖衫",
        "ROD_green-tea" => "焙茶千丝竹",
        "HAT_green-heron" => "苇心尖顶箬笠",
        "CLOTH_green-heron" => "盐泥连身涉水裤",
        "ROD_green-heron" => "滩涂苇笔",
        "HAT_blue-porcelain" => "白釉花簪",
        "CLOTH_blue-porcelain" => "浪纹工衣",
        "ROD_blue-porcelain" => "釉龙吐线杖",
        "HAT_blue-frostwood" => "霜杉护耳帽",
        "CLOTH_blue-frostwood" => "雪木牛角扣短外套",
        "ROD_blue-frostwood" => "鹿角霜叉",
        "HAT_blue-swallow" => "轻翼飞行耳麦",
        "CLOTH_blue-swallow" => "青燕滑翔背架",
        "ROD_blue-swallow" => "雨燕滑翼尺",
        "HAT_blue-chart" => "海图船长三角帽",
        "CLOTH_blue-chart" => "海雾手摇风机",
        "ROD_blue-chart" => "潮向量规",
        "HAT_blue-festival" => "潮鼓薄纱额冠",
        "CLOTH_blue-festival" => "岛祭宽袖法被",
        "ROD_blue-festival" => "潮鼓耳木槌",
        "HAT_blue-glaze" => "莓汽透明防护面屏",
        "CLOTH_blue-glaze" => "软糖管线工具腰封",
        "ROD_blue-glaze" => "莓汽糖管",
        "HAT_purple-kite" => "缎鸢木翼发扣",
        "CLOTH_purple-kite" => "云轨折叠翼架",
        "ROD_purple-kite" => "折骨纸鸢",
        "HAT_purple-moth" => "灯蛾触角头箍",
        "CLOTH_purple-moth" => "双翅绒领大衣",
        "ROD_purple-moth" => "灯蛾触须钩",
        "HAT_purple-ink" => "磁流焊接面罩",
        "CLOTH_purple-ink" => "炉口耐热护身装",
        "ROD_purple-ink" => "铸钢雷纹竿",
        "HAT_purple-quartz" => "石英裂壳工盔",
        "CLOTH_purple-quartz" => "晶核载物箱",
        "ROD_purple-quartz" => "晶洞错节矿杖",
        "HAT_purple-firefly" => "栖萤提灯簪",
        "CLOTH_purple-firefly" => "夜摊三足营灯",
        "ROD_purple-firefly" => "萤茧采光勺",
        "HAT_purple-aurora" => "星野针织头套",
        "CLOTH_purple-aurora" => "极地绗缝连身服",
        "ROD_purple-aurora" => "极光雪橇刃梢",
        "HAT_gold-sun" => "曙翼天使环",
        "CLOTH_gold-sun" => "年轮根座",
        "ROD_gold-sun" => "世界树初枝",
        "HAT_gold-crane" => "鹤羽前庭礼冠",
        "CLOTH_gold-crane" => "纸鹤仪仗圆台",
        "ROD_gold-crane" => "丹顶纸羽竿",
        "HAT_gold-whale" => "鱼群水镜圆盔",
        "CLOTH_gold-whale" => "鲸腹浮舱",
        "ROD_gold-whale" => "沉鲸弧肋",
        "HAT_gold-hour" => "齿轮钟塔高礼帽",
        "CLOTH_gold-hour" => "时砂维修束带",
        "ROD_gold-hour" => "逆刻擒纵长臂",
        "HAT_gold-wish" => "柿枝蝶冠",
        "CLOTH_gold-wish" => "柿绣圆领节衣",
        "ROD_gold-wish" => "熟柿走马灯挑杆",
        "HAT_gold-koi" => "鲤旗转轴顶饰",
        "CLOTH_gold-koi" => "朱鲤醒狮巡游甲",
        "ROD_gold-koi" => "飞鲤招潮旗",
        _ => LegacySkinName(skinId),
    };

    /// <summary>外观描述（同上）。</summary>
    public static string SkinDescription(string skinId) => skinId switch
    {
        "BASE_HAT" => "摘下头饰，吹吹河边的风。",
        "BASE_CLOTH" => "露出伙伴原本的花色。",
        "BASE_ROD" => "一根轻便的鱼竿，陪你从第一条鱼钓起。",
        "HAT_white-dawn" => "把一束麦穗系在头巾边，带上清晨的麦香。",
        "CLOTH_white-dawn" => "罩衫压了细褶，蹲在田埂上也很自在。",
        "ROD_white-dawn" => "白桦木削出的细竿，握久了会泛起柔光。",
        "HAT_white-knit" => "一颗栗子似的绒球，暖到耳朵尖。",
        "CLOTH_white-knit" => "一圈圈织进毛衫的花纹，像炉边剪的小雪花。",
        "ROD_white-knit" => "木柄烘成烟棕色，仿佛还留着炭火的余温。",
        "HAT_white-ferry" => "长长的后檐，正好挡住背后的日头。",
        "CLOTH_white-ferry" => "渡口常备的油布长衣，衣摆沾着咸咸的海风。",
        "ROD_white-ferry" => "芦梗般轻巧，适合坐在渡口等一天的潮。",
        "HAT_white-market" => "把帽沿折得整整齐齐，赶上早市第一锅热汤。",
        "CLOTH_white-market" => "围裙在身前交叠，藏着豆汤铺的香气。",
        "ROD_white-market" => "旧木竿上缠了细麻绳，摸得到一圈圈纹路。",
        "HAT_white-birch" => "戴好护目镜，让卷卷的刨花尽管飞。",
        "CLOTH_white-birch" => "扣好背带，木作小师傅准备出门了。",
        "ROD_white-birch" => "竿上的楔形纹路，记着第一次学木工的手艺。",
        "HAT_white-linen" => "晒得盐白的平顶草帽，留了一圈阴凉。",
        "CLOTH_white-linen" => "蓝边领子平铺在肩头，刚在海风里晾干。",
        "ROD_white-linen" => "细柄像一茎蒲草，竿尖向水面轻轻低头。",
        "HAT_green-frog" => "两只鼓鼓的蛙眼，悄悄探出荷叶丛。",
        "CLOTH_green-frog" => "把荷叶扣在身侧，换上池塘边的清凉绿。",
        "ROD_green-frog" => "把荷叶的脉络收进竿身，听雨滴落进池塘。",
        "HAT_green-orange" => "一片小橘叶，给斜戴的帽子添了点俏皮。",
        "CLOTH_green-orange" => "裹好采果裙，把山坡上的橘色带到水边。",
        "ROD_green-orange" => "挑一根弯弯的柑枝，去试试今天的潮水。",
        "HAT_green-ginkgo" => "帽檐卷成一片秋叶，轻轻拢住头顶。",
        "CLOTH_green-ginkgo" => "大袖随风舒展，像两片叠起来的银杏叶。",
        "ROD_green-ginkgo" => "一柄秋天的小扇子，把叶骨舒展成钓竿。",
        "HAT_green-courier" => "头盔两侧生出小翅膀，捎来溪谷的消息。",
        "CLOTH_green-courier" => "斜挎着邮差的袋子，今天的信寄往对岸。",
        "ROD_green-courier" => "把驿站的折尺展开，量一量溪水里的倒影。",
        "HAT_green-tea" => "茶布打个结，额前便添了一抹新绿。",
        "CLOTH_green-tea" => "斜襟配窄袖，穿着它去翻一炉春茶。",
        "ROD_green-tea" => "细竹染上焙茶色，竿梢挑着一缕茶香。",
        "HAT_green-heron" => "箬笠尖尖，像芦苇丛里露出的一座小山。",
        "CLOTH_green-heron" => "连身长裤带着潮滩的泥色，裤脚还留着盐霜。",
        "ROD_green-heron" => "芦苇做笔，把一圈水纹画在滩头。",
        "HAT_blue-porcelain" => "白瓷小花开在发间，花瓣上浮着一层釉光。",
        "CLOTH_blue-porcelain" => "把青蓝浪纹描在工服上，穿着走出窑坊。",
        "ROD_blue-porcelain" => "釉色顺着竿身流下，像一条探向水面的龙。",
        "HAT_blue-frostwood" => "厚厚的护耳把两边裹好，挡住河谷的风。",
        "CLOTH_blue-frostwood" => "一排牛角扣，扣住短外套里暖暖的空气。",
        "ROD_blue-frostwood" => "竿梢分出鹿角的枝杈，像刚结了一夜白霜。",
        "HAT_blue-swallow" => "耳边添了一双轻翼，等候远方的回音。",
        "CLOTH_blue-swallow" => "背起青燕的双翼，把天空的颜色带到岸上。",
        "ROD_blue-swallow" => "沿着雨燕掠过的弧线，挑起一根轻巧的竿。",
        "HAT_blue-chart" => "把一张海图折成三角帽，船长就位。",
        "CLOTH_blue-chart" => "带着小风机，坐在礁边听风从哪边来。",
        "ROD_blue-chart" => "用测风站的量规，指向潮水转弯的地方。",
        "HAT_blue-festival" => "薄纱绕过额前，像退潮时的一道白沫。",
        "CLOTH_blue-festival" => "披上祭典的宽袖短褂，等第一声鼓响。",
        "ROD_blue-festival" => "鼓槌变成了钓竿，海浪正好替它打拍子。",
        "HAT_blue-glaze" => "透过清亮的面屏，水面也像一层莓果糖衣。",
        "CLOTH_blue-glaze" => "把软糖似的管线收进腰封，整齐又鲜亮。",
        "ROD_blue-glaze" => "糖管弯出漂亮的弧度，像一口微甜的汽水。",
        "HAT_purple-kite" => "木翼扣住缎带，一只小鸢停在头顶。",
        "CLOTH_purple-kite" => "把云间的航线折进翼架，轻轻背在身后。",
        "ROD_purple-kite" => "沿着折骨展开纸鸢，让长线牵住一阵风。",
        "HAT_purple-moth" => "两根弯弯的触角，把夜色也勾了过来。",
        "CLOTH_purple-moth" => "绒领暖暖，背后拢着一对安静的翅膀。",
        "ROD_purple-moth" => "竿梢向内弯起，像触须碰到一星灯火。",
        "HAT_purple-ink" => "焊接面罩映着紫光，像工坊熄灯前的最后一刻。",
        "CLOTH_purple-ink" => "穿上厚实的护身装，带着炉火的余温出门。",
        "ROD_purple-ink" => "细小的电光沿钢纹跳过，在竿梢一闪。",
        "HAT_purple-quartz" => "石英从盔顶的裂缝里探出一点亮色。",
        "CLOTH_purple-quartz" => "把今天采到的晶核装好，背下一座小矿山。",
        "ROD_purple-quartz" => "矿杖一节错开一节，藏着晶洞深处的光。",
        "HAT_purple-firefly" => "一盏小灯栖在发间，替夜市留住一点微光。",
        "CLOTH_purple-firefly" => "带上三足营灯，在岸边摆个小小的夜摊。",
        "ROD_purple-firefly" => "竿梢弯成勺，像是要舀起水里的星光。",
        "HAT_purple-aurora" => "针织头套包住脸颊，只留一小片迎风的地方。",
        "CLOTH_purple-aurora" => "绗缝里蓄着暖意，适合守候漫长的极夜。",
        "ROD_purple-aurora" => "雪橇刃般的竿梢，划开一抹淡淡的极光。",
        "HAT_gold-sun" => "小翅膀守着一圈晨光，金色光点时隐时现。",
        "CLOTH_gold-sun" => "坐进树根围成的年轮里，看金叶慢慢飘落。",
        "ROD_gold-sun" => "世界树的第一根嫩枝，叶尖还闪着晨光。",
        "HAT_gold-crane" => "鹤羽从额前舒展，轻轻托起一顶礼冠。",
        "CLOTH_gold-crane" => "在圆台上坐稳，陪纸鹤一起迎接清晨。",
        "ROD_gold-crane" => "红顶点在纸羽之间，竿骨折出白鹤的姿态。",
        "HAT_gold-whale" => "隔着圆圆的水镜，仿佛能看见一群小鱼。",
        "CLOTH_gold-whale" => "坐进鲸鱼肚子似的浮舱，身边冒出一串气泡。",
        "ROD_gold-whale" => "竿身弯成鲸肋的弧度，带着深海的蓝。",
        "HAT_gold-hour" => "把一座小钟塔戴在头顶，齿轮藏在帽檐间。",
        "CLOTH_gold-hour" => "系好维修束带，收起从钟里漏下的时砂。",
        "ROD_gold-hour" => "钟表的长臂伸向水面，像要拨回一小格时光。",
        "HAT_gold-wish" => "柿枝绕成花冠，一只小蝶停在枝头。",
        "CLOTH_gold-wish" => "圆领节衣绣满熟柿，把丰收的喜气穿在身上。",
        "ROD_gold-wish" => "挑起一盏熟柿色的走马灯，等天边亮起晚霞。",
        "HAT_gold-koi" => "鲤旗高高扬起，巡游从头顶开始。",
        "CLOTH_gold-koi" => "朱红的甲衣借来醒狮的神气，衬着一身喜色。",
        "ROD_gold-koi" => "把飞鲤挂上长竿，让它迎着潮水游向天空。",
        _ => "",
    };

    /// <summary>六位伙伴的名字（Q34 定稿"六位伙伴"）。</summary>
    public static string RoleName(string roleId) => roleId switch
    {
        "F01" => "墨豆",
        "F02" => "糯耳",
        "F03" => "圆尾",
        "F04" => "团爪",
        "F05" => "栗团",
        "F06" => "薯伯",
        _ => "墨豆",
    };

    /// <summary>六位伙伴的介绍（同上）。</summary>
    public static string RoleIntro(string roleId) => roleId switch
    {
        "F01" => "墨豆总把小翅膀收得整整齐齐，直到浮漂动了。",
        "F02" => "糯耳垂着一对粉耳朵，最喜欢听水边的风。",
        "F03" => "圆尾常顺着河岸散步，走累了就找个地方下竿。",
        "F04" => "团爪喜欢盯着涟漪，偶尔也会盯上自己的倒影。",
        "F05" => "栗团把蓬松的尾巴拢在身边，一坐就是一下午。",
        "F06" => "薯伯总能挑到最舒服的位置，慢悠悠地等鱼来。",
        _ => "",
    };

    /// <summary>
    /// B14 以前的 16 件占位外观（WEB_CHAR、WEB_ROD、WEB_GLOVE、WEB_SCENE 和基础件）已清退，只在账本里的旧抽奖回执上还会出现：
    /// 照旧定稿（03 B0-B1界面文案定稿 §9）的名字显示，不把 ID 露给玩家（B14-93，Q34"历史回执可查"）。
    /// </summary>
    public static string LegacySkinName(string skinId) => skinId switch
    {
        "BASE_CHAR" or "BASE_GLOVE" or "BASE_SCENE" => "默认",
        "WEB_CHAR_01" => "草帽背带",
        "WEB_CHAR_02" => "黄雨衣",
        "WEB_CHAR_03" => "条纹领巾",
        "WEB_ROD_01" => "薄荷竿",
        "WEB_ROD_02" => "竹节竿",
        "WEB_ROD_03" => "金环竿",
        "WEB_GLOVE_01" => "黄胶手套",
        "WEB_GLOVE_02" => "叶纹手套",
        "WEB_GLOVE_03" => "深蓝手套",
        "WEB_SCENE_01" => "暖灯",
        "WEB_SCENE_02" => "细雨",
        "WEB_SCENE_03" => "月光",
        _ => "外观",
    };

    /// <summary>TXT-SKIN-001</summary>
    public static string Category(SkinCategory c) => c switch
    {
        SkinCategory.Hat => "头饰",
        SkinCategory.Cloth => "衣服",
        _ => "鱼竿",
    };

    /// <summary>TXT-SKIN-021</summary>
    public static string Tier(SkinTier? t) => t switch
    {
        SkinTier.White => "白色",
        SkinTier.Green => "绿色",
        SkinTier.Blue => "蓝色",
        SkinTier.Purple => "紫色",
        SkinTier.Gold => "金色",
        _ => "",
    };

    public const string RoleEntry = "选择角色"; // TXT-ROLE-001
    public const string RoleFirstTime = "选一位伙伴，一起去钓鱼吧。以后可以随时更换。"; // TXT-ROLE-002
    public const string RoleConfirm = "就选这位"; // TXT-ROLE-003
    public const string RoleInUse = "使用中"; // TXT-ROLE-004
    public const string SkinShared = "获得的外观可供六位伙伴使用，头饰、衣服和鱼竿可以自由搭配。"; // TXT-SKIN-023
    public const string LegacyCleared = "旧版人物外观、鱼竿、手套和场景外观已移除，不补发金币或外观。你的金币余额和捕鱼进度已保留。"; // TXT-SKIN-022

    // ---- 模式与窗口（定稿 §2） ----

    /// <summary>TXT-B0-001</summary>
    public static string ModeName(FishingMode m) => m switch
    {
        FishingMode.Lure => "路亚",
        FishingMode.Wade => "摸鱼",
        _ => "手竿",
    };

    /// <summary>TXT-B0-002/003/004</summary>
    public static string ModeHelp(FishingMode m) => m switch
    {
        FishingMode.Lure => "工作时输入键盘或点击鼠标，角色就会提竿。第500次有50%机会出鱼；本轮累计到1000次必得一条。成功后本轮重新计数。",
        FishingMode.Wade => "工作时输入键盘或点击鼠标，角色就会探水。每累计200次有20%机会出鱼；本轮累计到2000次必得一条。成功后本轮重新计数。",
        _ => "选择手竿后，累计30分钟有效时间就能获得一条鱼。切换地图或玩法会暂停，回来接着等。",
    };

    public const string CollapseHelp = "收起为头像，点击恢复，按住拖动。收起期间当前玩法继续运行。"; // TXT-B0-011
    public const string CloseHelp = "关闭小窗会暂停输入计数和手竿计时。重新打开后继续已保存的进度。"; // TXT-B0-012
    public const string PlaceHelp = "单击岸边或浅水中的可用位置选位；按住角色或水面拖动小窗。选位、拖窗和菜单操作不计捕鱼输入。"; // TXT-B0-013

    // ---- 设置与说明（定稿 §3） ----

    public const string PassthroughHelp = "开启后，透明留白处的点击会交给下层界面；关闭后，留白仍保持透明。"; // TXT-SET-003
    public const string DemoSwitchNote = "网页演示开关，不会改变系统置顶，也不会接收其他网页或软件的输入。"; // TXT-SET-004
    public const string InputScopeHelp = "仅统计本页面内游戏界面以外的真实键盘按下和鼠标点击。其他网页、地址栏及其他软件中的输入不会计入。"; // TXT-SET-005
    public const string ClosedState = "小窗已关闭，输入计数和手竿计时已暂停。"; // TXT-SET-007
    public const string MuteHelp = "静音只影响声音，不影响动作、计数和鱼获。"; // TXT-SET-008
    public const string TrialNote = "试玩版本，部分美术为临时素材。好友联机与更多鱼缸尚未开放。"; // TXT-SET-009
    public const string FakeDesktopNote = "这是网页内的模拟桌面，不会控制真实系统桌面。"; // TXT-SET-010
    public const string ArtPlaceholder = "当前美术为临时素材，正式素材将逐步替换。"; // TXT-SET-013

    // ---- PC 置顶与后台输入（文案交接 05，只在 PC 版显示；网页仍用上面的 TXT-SET-004/005） ----

    public const string PcTopmostHelp = "开启后，游戏小窗会保持在其他普通窗口上方。"; // TXT-PC-003
    public const string PcInputScope = "开启后台输入后，会统计游戏界面以外的键盘按下和鼠标点击次数，用于角色动作和捕鱼进度。"; // TXT-PC-004
    public const string PcInputPrivacy = "只统计次数，不保存键名、输入文字、点击位置或软件名称。"; // TXT-PC-005
    public const string PcInputExcluded = "游戏菜单、选位、拖窗、缩放和收起恢复操作不计入捕鱼次数。"; // TXT-PC-006
    public const string PcInputIntro = "已开启后台输入，将统计游戏界面以外的按键和点击次数。可在设置中随时关闭。"; // TXT-PC-007
    public const string PcInputTurnedOn = "后台输入已开启。"; // TXT-PC-008
    public const string PcInputTurnedOff = "后台输入已关闭。"; // TXT-PC-009
    public const string PcInputOffNote = "关闭后，路亚不再累计工作输入，已有进度保留。手竿仍按有效时间计时。"; // TXT-PC-010
    public const string PcInputCollapsedNote = "收起或被其他窗口遮挡时，后台输入仍按开关运行。退出游戏后停止。"; // TXT-PC-011
    public const string PcPoleNote = "手竿在收起或被遮挡时继续累计有效时间，退出停止，不补离线时间。"; // TXT-PC-012
    public const string PcInputStarting = "正在启动后台输入…"; // TXT-PC-013
    public const string PcInputFailed = "后台输入启动失败，当前没有采集工作输入。请重试。"; // TXT-PC-014
    public const string PcInputUnsupported = "当前环境暂不支持后台输入，路亚暂不累计工作输入。"; // TXT-PC-015
    public const string PcInputInterrupted = "后台输入已中断，请重试。"; // TXT-PC-016
    public const string PcInputIdle = "尚未采集"; // TXT-PC-017
    public const string PcInputRunning = "正在采集"; // TXT-PC-018
    public const string PcInputOff = "已关闭"; // TXT-PC-019
    public const string PcInputNoBackfill = "只有已接受并确认的输入会用于捕鱼，不会补算无法采集的时段。"; // TXT-PC-020
    public const string PcTrialNote = "PC试玩版已接入桌面窗口；后台输入以设置中的实际状态为准。Steam好友联机尚未开放。"; // TXT-PC-022
    public const string PcInputHelpEntry = "输入说明"; // TXT-PC-023

    // ---- 计数、计时与保存（定稿 §4） ----

    public static string TotalTitle(long n) => $"总累计 {n} 次"; // TXT-STAT-002
    public static string CycleTitle(long count, int next) => $"本轮 {count} 次，下一次判定在第 {next} 次。"; // TXT-STAT-003
    public static string CoinsTitle(long n) => $"金币 {n}"; // TXT-STAT-005
    public static string PoleShort(long elapsedMs) => $"{Clock(elapsedMs)}/30:00"; // TXT-STAT-007
    public static string PoleRunning(long elapsedMs) => $"手竿计时中，还需 {Clock(CaptureRules.PoleIntervalMs - elapsedMs, up: true)}。"; // TXT-STAT-008
    public static string PolePaused(long elapsedMs) => $"手竿已暂停，已累计 {Clock(elapsedMs)}。"; // TXT-STAT-009
    public const string PoleRules = "网页开着时计时，切到其他标签页或最小化仍可累计。收起头像继续计时，关闭小窗或网页停止计时，不补离线时间。"; // TXT-STAT-010
    public const string PoleGapRule = "两次计时检查间隔超过5分钟时，该段时间不计入手竿进度。"; // TXT-STAT-011
    public const string PoleGapHappened = "刚才的计时检查间隔超过5分钟，这一段未计入。"; // TXT-STAT-012

    public const string SaveRetry = "保存失败，尚未确认的进度不会显示为已获得。请重试。"; // TXT-SAVE-002
    public const string SaveFailed = "保存失败，什么都没变，可以再试一次。"; // TXT-SAVE-003
    public const string LoadFailed = "读档失败，现有存档未被覆盖。请重试。"; // TXT-SAVE-004
    public const string ReadOnlyPage = "当前页面只读。请在正在运行游戏的页面继续操作。"; // TXT-SAVE-005
    public const string UnknownVersion = "当前存档版本无法读取，现有数据未被覆盖。"; // TXT-SAVE-006
    public const string NotReady = "存档尚未准备好，请稍后重试。"; // TXT-SAVE-007

    // ---- 鱼获、鱼篓与出售（定稿 §5） ----

    public static string NewFishTitle(int n) => $"新鱼 {n} 条"; // TXT-CATCH-005
    public static string Picked(int n) => $"已选 {n} 条"; // TXT-BASKET-006
    public static string SaleTitle(int n) => $"确认出售 {n} 条？"; // TXT-SALE-001
    public static string SaleLine(string speciesId, int mm, int price) => $"{FishName(speciesId)} · {Cm(mm)} · {price} 金币"; // TXT-SALE-002
    public const string SaleFinal = "确认后鱼将被出售，本轮不支持撤销。"; // TXT-SALE-003
    public static string SaleReceipt(int n, int delta, int balance) => $"卖出 {n} 条，+{delta}，余额 {balance}。"; // TXT-SALE-005
    public const string SaleStale = "鱼或报价有变化，请重新选择后再卖。"; // TXT-SALE-006
    public const string SaleNothing = "请先选择要出售的鱼。"; // TXT-SALE-008
    public static string DrawLedgerDetail(int cost, int refund) => $"扣除 {cost}，重复返还 {refund}。"; // TXT-LEDGER-004

    // ---- 收藏与记录（定稿 §6） ----

    public const string TankEmpty = "鱼缸是空的，从鱼篓放鱼进来。"; // TXT-TANK-003
    public const string TankHelp = "点缸里的鱼可以取回。"; // TXT-TANK-004
    public const string TankFull = "鱼缸满了（20/20），鱼还在鱼篓里。"; // TXT-TANK-006
    public const string TankBackgroundHelp = "鱼缸显示在钓鱼场景后方，鱼在缸里游动，不影响当前地图和选位。"; // TXT-TANK-007
    public const string MoreTanksClosed = "更多鱼缸尚未开放。"; // TXT-TANK-008
    public static string Found(int n) => $"已发现 {n}/6"; // TXT-RECORD-001
    public const string Unknown = "？"; // TXT-RECORD-002
    public static string Longest(int mm) => $"最长 {Cm(mm)}"; // TXT-RECORD-003
    public static string Caught(long n, long firstMs) => $"抓到 {n} 次 · 首次 {FullTime(firstMs)}"; // TXT-RECORD-004
    public const string RecordHelp = "卖鱼和收藏都不会清除捕获记录。"; // TXT-RECORD-005

    // ---- 皮肤（定稿 §7） ----

    public const string SkinLocked = "还没拥有，获得后可以装备。"; // TXT-SKIN-004
    public const string DrawPrice = "每抽100金币，重复返20金币。"; // TXT-SKIN-005
    public const string DrawOdds = "共90件外观，白色44%、绿色30%、蓝色20%、紫色5%、金色1%。每个品阶有18件，同品阶内每件机会相同。普通抽取可能重复，切换页签不会改变抽取范围。"; // TXT-SKIN-006（Q34 定稿）
    public const string DrawRules = "每次获得一件外观。连续4次抽到重复外观后，下一抽必得新款。抽到新款后，连续重复次数清零。"; // TXT-SKIN-020
    public static string Streak(int n) => $"连续重复 {n}/4"; // TXT-SKIN-007
    public const string NextIsNew = "下一抽必出新款。"; // TXT-SKIN-008
    public static string GuaranteedOdds(int unowned) => $"本次只从尚未拥有的外观中等概率抽取，每款机会为1/{unowned}。"; // TXT-SKIN-009
    public static string DrawNew(string skinId) => $"获得新外观：{SkinName(skinId)}。"; // TXT-SKIN-012
    public static string DrawDuplicate(string skinId) => $"重复外观：{SkinName(skinId)}，返还20金币。"; // TXT-SKIN-013
    public static string NotEnough(long lack) => $"金币不够，还差 {lack}。"; // TXT-SKIN-014
    public const string AllOwned = "已拥有全部可抽外观，不再扣除金币。"; // TXT-SKIN-015
    public const string CosmeticOnly = "外观只改变样子，不影响出鱼、售价或鱼缸容量。"; // TXT-SKIN-016
    public const string EquipHelp = "新外观不会自动装备，可以在这里主动更换。"; // TXT-SKIN-017
    public static string DrawConfirm(long balance) => $"花费100金币抽取一次？当前余额 {balance}。"; // TXT-SKIN-010
    public const string DrawConfirmNote = "重复返还会在抽取后到账，开始抽取前需有100金币。"; // TXT-SKIN-011
    public const string AllOwnedTag = "已集齐"; // TXT-SKIN-015
    public const string ArtNotReady = "外观资源尚未准备好，本次未扣除金币。"; // TXT-SKIN-018
    /// <summary>TXT-SKIN-002</summary>
    public const string StateLocked = "未拥有", StateOwned = "已拥有", StateEquipped = "装备中";
    /// <summary>TXT-SKIN-003</summary>
    public const string ActPreview = "预览", ActEquip = "装备", ActDraw = "抽取", ActOdds = "查看内容";

    // ---- 格式（定稿 §1） ----

    /// <summary>体长：整数毫米显示成一位小数的厘米，不经过浮点。</summary>
    public static string Cm(int mm) => $"{mm / 10}.{mm % 10} cm";

    // ---- 同图房间，网页本机模拟（《文案交接 v0.1/04 B3房间文案定稿》，Q22 答复）。PC 真实房间的 038—048 网页不接 ----

    public const string RoomSimIntro = "本机模拟好友，用于体验同图陪伴。当前不会连接真实好友或Steam。"; // TXT-ROOM-002
    public static string SimFriendName(int n) => $"模拟好友{n}"; // TXT-ROOM-010
    public const string RoomSampleNote = "模拟鱼获和鱼缸仅作展示，不会加入你的鱼篓、金币或捕获记录。"; // TXT-ROOM-011
    public const string RoomNone = "还未进入模拟房间。"; // TXT-ROOM-012
    public const string RoomRefreshNote = "刷新会结束本次模拟，个人进度和资产按已保存状态恢复。"; // TXT-ROOM-013
    public const string RoomNoInvite = "网页版暂不提供真实邀请链接。Steam好友邀请将在PC版接入。"; // TXT-ROOM-014
    public static string RoomCount(int n) => $"{n}/{Room.Capacity}"; // TXT-ROOM-016（上限跟内核，B13 起 5 人）
    public static string RoomCountFull(int n) => $"房间人数 {n}/{Room.Capacity}（含房主）"; // TXT-ROOM-016
    public static string RoomMap(string map) => $"当前地图：{map}"; // TXT-ROOM-018
    public const string RoomHostOnlyMap = "只有房主可以切换地图。"; // TXT-ROOM-019
    public const string RoomHostMapHelp = "切换后，全房成员会一起前往所选地图。各地图进度分别保留。"; // TXT-ROOM-020
    public static string RoomFollowed(string map) => $"已跟随房间前往{map}，原地图进度已保留。"; // TXT-ROOM-021
    public static string RoomLeft(string map) => $"已离开房间，留在{map}。个人进度和资产已保留。"; // TXT-ROOM-023
    public static readonly string RoomFull = $"房间已满（{Room.Capacity}/{Room.Capacity}）。"; // TXT-ROOM-024
    public const string RoomFollowHostNote = "房间场景主题与背景鱼缸跟随当前房主，离房后恢复你的显示设置。"; // TXT-ROOM-025
    public const string RoomOwnOutfitNote = "每位成员显示自己装备的人物、鱼竿和手套。"; // TXT-ROOM-026
    public const string RoomMigratingLocked = "正在切换房主，暂时不能切图或换位。"; // TXT-ROOM-027
    public const string RoomEnded = "房间已结束，已返回单机。个人进度和资产已保留。"; // TXT-ROOM-028
    public const string RoomMigrating = "房主已离开，正在切换房主…"; // TXT-ROOM-029
    public static string RoomNewHost(string name) => $"{name}已成为房主。"; // TXT-ROOM-030
    public const string RoomMigrationFailed = "房主迁移失败，已返回单机。个人进度和资产已保留。"; // TXT-ROOM-031
    public static string RoomRejoined(string name) => $"{name}已重新加入房间。"; // TXT-ROOM-033
    public static string RoomMemberGone(string name) => $"{name}已断线，位置已释放。"; // TXT-ROOM-034
    public const string RoomSelfDropped = "连接已中断，原位置已释放。重新加入后会重新安排位置。"; // TXT-ROOM-035
    public const string RoomRejoining = "正在重新加入房间…"; // TXT-ROOM-036
    public const string RoomRejoinFailed = "重新加入失败，你仍可继续单机游玩。"; // TXT-ROOM-037
    public static string FriendCatchTitle(string name) => $"{name}的新鱼获"; // TXT-ROOM-049
    public static string FriendCatchLine(string speciesId, int mm) => $"{FishName(speciesId)} · {mm / 10}.{mm % 10} cm"; // TXT-ROOM-050、059
    public const string FriendCatchNote = "好友收获只作展示，不会加入你的鱼篓、新鱼数量或捕获记录。"; // TXT-ROOM-052
    public static string TankViewTitle(string name) => $"{name}的背景鱼缸"; // TXT-ROOM-054
    public const string TankShareNote = "同房成员可查看你当前设为背景的鱼缸；鱼篓、金币和其他收藏不会在这里公开。"; // TXT-ROOM-055
    public const string TankReadOnlyNote = "这里只能查看，不能取回、出售或加入自己的收藏。"; // TXT-ROOM-056
    public const string TankNotSet = "对方还未设置背景鱼缸。"; // TXT-ROOM-057
    public const string FriendTankEmpty = "这个鱼缸暂时没有鱼。"; // TXT-ROOM-058
    public static string TankOccupancy(int n) => $"{n}/20"; // TXT-ROOM-059
    public const string TankGone = "对方已离开房间，暂时无法查看。"; // TXT-ROOM-060
    public const string TankExpired = "这份展示已失效，请返回房间重新选择成员。"; // TXT-ROOM-063
    public const string FriendSoundNote = "好友收获提示音受静音开关控制；静音后仍显示动作和卡片。"; // TXT-ROOM-064

    // PC 真实房间（B9 先接在本机回环上，B10 接 Steam）
    public const string NetCreate = "创建房间"; // TXT-ROOM-038
    public const string NetCreating = "正在创建房间…"; // TXT-ROOM-039
    public const string NetWaiting = "等待好友加入…"; // TXT-ROOM-039
    public const string NetInviteSent = "已发出邀请，等待好友加入。"; // TXT-ROOM-040
    public const string NetJoining = "正在加入房间…"; // TXT-ROOM-041
    public const string NetJoined = "已加入房间。"; // TXT-ROOM-042
    public const string NetInviteGone = "邀请已失效，或房间已结束。"; // TXT-ROOM-043
    public const string NetVersionMismatch = "游戏版本不一致，暂时无法加入。"; // TXT-ROOM-044
    public const string NetCreateFailed = "创建房间失败，请重试。"; // TXT-ROOM-045
    public const string NetJoinFailed = "加入房间失败，请重试。"; // TXT-ROOM-046
    public const string NetRoomGone = "房间已结束，无法重新加入。"; // TXT-ROOM-048
    public const string NetSteamNeeded = "请先启动并登录Steam，再与好友同房。你仍可继续单机游玩。"; // TXT-ROOM-065
    public const string NetFriendsTitle = "在线Steam好友"; // TXT-ROOM-066
    public const string NetFriendOnline = "在线"; // TXT-ROOM-067
    public const string NetFriendPlaying = "正在玩桌面摸鱼"; // TXT-ROOM-068
    public const string NetFriendInRoom = "已在房间里"; // TXT-ROOM-069
    public const string NetInvite = "邀请"; // TXT-ROOM-070
    public const string NetNoFriends = "暂时没有在线的Steam好友。"; // TXT-ROOM-071
    public const string Processing = "正在处理，请稍候。"; // TXT-SKIN-019

    /// <summary>列表里的短时间。</summary>
    public static string Time(long ms) =>
        DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString("M/d HH:mm");

    /// <summary>完整详情里的时间：YYYY-MM-DD HH:mm。</summary>
    public static string FullTime(long ms) =>
        DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString("yyyy-MM-dd HH:mm");

    /// <summary>mm:ss。已过时间向下取整到秒；剩余时间向上取整（还差半秒也写 00:01，不提前写 00:00）。</summary>
    public static string Clock(long ms, bool up = false)
    {
        long s = up ? (ms + 999) / 1000 : ms / 1000;
        return $"{s / 60:00}:{s % 60:00}";
    }
}
