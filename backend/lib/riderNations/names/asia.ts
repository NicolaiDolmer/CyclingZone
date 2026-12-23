import { tradition } from "../nameTradition.ts";

export const GEORGIAN = tradition(
  `Giorgi, Luka, Nikoloz, Davit, Levan, Irakli, Saba, Sandro, Lasha, Zurab, Tornike, Vakhtang, Beka, Archil, Otar,
   Guram, Revaz, Shota, Temur, Mate, Andria, Dachi, Gabriel, Ilia`,
  `Beridze, Kapanadze, Gelashvili, Maisuradze, Giorgadze, Lomidze, Tsiklauri, Bolkvadze, Nozadze, Khutsishvili,
   Abuladze, Shengelia, Gogoladze, Mamulashvili, Chkheidze, Janelidze, Kiknadze, Lortkipanidze, Meladze, Metreveli,
   Mikeladze, Nadiradze, Sharashidze, Tabatadze, Tsereteli, Papuashvili, Gogichaishvili, Kobakhidze`,
);

export const ARMENIAN = tradition(
  `Davit, Narek, Hayk, Tigran, Arman, Gor, Aram, Samvel, Karen, Levon, Vahe, Hovhannes, Gevorg, Sargis, Artur, Robert,
   Erik, Mher, Ashot, Suren, Edgar, Hakob, Grigor, Vardan`,
  `Harutyunyan, Sargsyan, Hakobyan, Khachatryan, Hovhannisyan, Grigoryan, Petrosyan, Vardanyan, Gevorgyan, Karapetyan,
   Poghosyan, Mkrtchyan, Avetisyan, Stepanyan, Manukyan, Abrahamyan, Martirosyan, Danielyan, Simonyan, Galstyan,
   Ghazaryan, Margaryan, Melkonyan, Asatryan, Babayan, Davtyan, Movsisyan, Tadevosyan`,
);

export const KAZAKH = tradition(
  `Aidar, Yerlan, Daniyar, Nursultan, Alisher, Arman, Bekzat, Dias, Miras, Nurbergen, Sanzhar, Temirlan, Yerassyl,
   Zhandos, Askhat, Azamat, Adil, Olzhas, Rustem, Samat, Aibek, Alikhan, Almas, Bauyrzhan, Kairat, Madi, Talgat, Abylai,
   Ansar, Beibarys, Dauren, Nurlan, Yernar, Zhanibek`,
  `Akhmetov, Omarov, Ospanov, Suleimenov, Iskakov, Abdrakhmanov, Zhumabayev, Kassymov, Nurmagambetov, Sadykov,
   Tulegenov, Kenzhebayev, Baizhanov, Serikbayev, Mukhamedzhanov, Kaliyev, Karimov, Yessimov, Zhaksylykov, Amanzholov,
   Ibragimov, Kuanyshev, Rakhimov, Tleubayev, Utegenov, Yermekov, Aitbayev, Alimbekov, Shaikenov, Smagulov, Abenov,
   Duissenov, Kozhakhmetov, Zhunussov`,
);

export const KAZAKH_RUSSIAN = tradition(
  `Andrey, Nikita, Maxim, Artyom, Vadim, Ilya, Denis, Kirill, Dmitriy, Anton, Igor, Gleb, Roman, Alexey, Yegor, Stepan,
   Matvey, Timofey`,
  `Kuznetsov, Popov, Sokolov, Morozov, Volkov, Petrov, Semyonov, Pavlov, Nikitin, Zaitsev, Orlov, Belov, Frolov, Gusev,
   Titov, Kovalev, Lebedev, Makarov, Grigoryev, Tarasov, Medvedev, Komarov`,
);

export const UZBEK = tradition(
  `Aziz, Jasur, Bobur, Sardor, Otabek, Shohruh, Jamshid, Dilshod, Javohir, Sherzod, Ulugbek, Nodir, Islom, Behruz,
   Doston, Farrukh, Muzaffar, Akmal, Diyor, Abbos, Temur, Sanjar`,
  `Karimov, Rakhimov, Yusupov, Abdullaev, Tursunov, Saidov, Khalilov, Nazarov, Umarov, Ismoilov, Mirzaev, Kholmatov,
   Ergashev, Sattorov, Usmonov, Khamidov, Juraev, Rustamov, Bobojonov, Olimov, Sobirov, Toshmatov, Qodirov, Nurmatov`,
);

// Mongoler bruger faderens navn som efternavn.
export const MONGOLIAN = tradition(
  `Batbayar, Enkhtaivan, Temuulen, Tegshbayar, Otgonbayar, Munkhbat, Ganzorig, Bilguun, Anand, Naranbaatar, Tuguldur,
   Batzorig, Sukhbat, Erdenebat, Ganbaatar, Khangai, Munkh-Erdene, Tsogtbaatar, Battulga, Enkhbold`,
  `Batsaikhan, Ganbold, Bold, Dorj, Baatar, Ochirbat, Purev, Sukhbaatar, Tseren, Gantulga, Enkhbayar, Davaadorj,
   Nyamdorj, Lkhagvasuren, Munkhjargal, Tumurbaatar, Batmunkh, Damdinsuren, Erdenebileg, Jargalsaikhan, Natsagdorj,
   Tserendorj, Chuluun, Gankhuyag`,
);

export const TURKISH = tradition(
  `Yusuf, Ömer, Mustafa, Emir, Mehmet, Ahmet, Ali, Kerem, Berat, Emre, Burak, Can, Mert, Kaan, Efe, Arda, Furkan, Enes,
   Batuhan, Onur, Hakan, Barış, Deniz, Oğuz, Serkan, Tolga, Umut, Halil, Murat, Berk, Doğukan, Çağan, Samet, Alperen`,
  `Yılmaz, Kaya, Demir, Çelik, Şahin, Yıldız, Yıldırım, Öztürk, Aydın, Özdemir, Arslan, Doğan, Kılıç, Aslan, Çetin,
   Kara, Koç, Kurt, Özkan, Şimşek, Polat, Korkmaz, Özcan, Çakır, Yavuz, Acar, Şen, Aktaş, Güler, Yalçın, Güneş, Bozkurt,
   Bulut, Keskin, Ünal, Turan, Gül, Özer, Işık, Kaplan, Avcı, Sarı, Tekin, Taş, Köse, Yüksel, Ateş, Aksoy`,
);

export const ISRAELI = tradition(
  `Noam, Itai, Omer, Yonatan, Ariel, Daniel, Eitan, Ori, Yair, Roi, Guy, Amit, Nadav, Tomer, Yuval, Ido, Gal, Lior,
   Eyal, Nir, Oren, Shahar, Tal, Yoav, Asaf, Uri`,
  `Cohen, Levi, Mizrahi, Peretz, Biton, Dahan, Avraham, Friedman, Malka, Azulay, Katz, Yosef, Amar, Ohayon, Hadad,
   Gabay, Ben David, Adler, Shapira, Golan, Segal, Klein, Barak, Shalev, Regev, Harel, Sela, Mor`,
);

export const IRANIAN = tradition(
  `Amir, Mohammad, Ali, Reza, Hossein, Mehdi, Arash, Behnam, Navid, Farhad, Hamid, Kian, Parsa, Soroush, Pouya, Milad,
   Omid, Siavash, Mahan, Arman, Danial, Kaveh`,
  `Ahmadi, Hosseini, Mohammadi, Karimi, Rezaei, Moradi, Jafari, Heydari, Rahimi, Ebrahimi, Sadeghi, Kazemi, Ghasemi,
   Akbari, Rostami, Shahbazi, Nazari, Bagheri, Yousefi, Zamani, Asadi, Soltani, Mousavi, Amiri, Mirzaei, Farahani`,
);

export const EMIRATI = tradition(
  `Ahmed, Saif, Mohammed, Khalid, Hamad, Sultan, Abdulla, Majid, Rashid, Omar, Salem, Mansoor, Jaber, Zayed, Khalifa,
   Humaid, Obaid, Faisal, Hamdan, Tariq`,
  `Al Mansoori, Al Hammadi, Al Marzooqi, Al Shamsi, Al Nuaimi, Al Ali, Al Mazrouei, Al Ketbi, Al Suwaidi, Al Blooshi,
   Al Zaabi, Al Dhaheri, Al Kaabi, Al Muhairi, Al Falasi, Al Hosani, Al Romaithi, Al Qubaisi, Al Remeithi, Al Ameri`,
);

export const JAPANESE = tradition(
  `Haruto, Yuto, Sota, Yuki, Haruki, Sora, Riku, Ren, Hinata, Yuma, Kota, Kaito, Ryota, Yusei, Itsuki, Minato, Takumi,
   Tsubasa, Hiroto, Daiki, Kenta, Shun, Naoki, Ryo, Kazuki, Taiga, Asahi, Eita, Koki, Keita, Masato, Rento, Shota,
   Tatsuya, Yamato, Yusuke, Koya, Hayato, Issei, Kakeru, Sho, Genta`,
  `Sato, Suzuki, Takahashi, Tanaka, Ito, Watanabe, Yamamoto, Nakamura, Kobayashi, Kato, Yoshida, Yamada, Sasaki,
   Yamaguchi, Matsumoto, Inoue, Kimura, Hayashi, Shimizu, Yamazaki, Mori, Abe, Ikeda, Hashimoto, Yamashita, Ishikawa,
   Nakajima, Maeda, Fujita, Ogawa, Goto, Okada, Hasegawa, Murakami, Kondo, Ishii, Saito, Sakamoto, Endo, Aoki, Fujii,
   Nishimura, Fukuda, Ota, Miura, Takeuchi, Nakagawa, Okamoto, Matsuda, Harada, Nakano, Ono, Tamura, Fujiwara, Shibata,
   Sakai, Kudo, Yokoyama, Miyazaki, Uchida`,
);

export const KOREAN = tradition(
  `Min-jun, Seo-jun, Do-yun, Ye-jun, Si-woo, Ha-jun, Joo-won, Ji-ho, Ji-hu, Jun-seo, Geon-woo, Hyun-woo, Woo-jin,
   Seon-woo, Yu-jun, Jung-woo, Seung-hyun, Jun-hyeok, Dong-hyun, Sung-min, Tae-yang, Min-kyu, Jae-won, Sang-hoon,
   Young-jae, Ji-hoon, Tae-hyun, Chan-woo, Kyung-min, Jin-woo`,
  `Kim, Lee, Park, Choi, Jung, Kang, Cho, Yoon, Jang, Lim, Han, Oh, Seo, Shin, Kwon, Hwang, Ahn, Song, Hong, Yoo, Bae,
   Moon, Yang, Son, Baek, Heo, Nam, Noh, Ha, Jeon, Cha, Joo, Woo, Koo, Min, Ryu, Na, Jin, Ji, Um`,
);

export const CHINESE = tradition(
  `Zihao, Haoran, Yichen, Zixuan, Yuxuan, Junjie, Haoyu, Mingyu, Jiahao, Tianyu, Wenbo, Zhiyuan, Yifan, Jiaming, Bowen,
   Hongyu, Jianhua, Jiawei, Junhao, Kaiwen, Lei, Peng, Qiang, Rui, Shihao, Weijie, Xiaolong, Yang, Yongjie, Zhihao,
   Zhenyu, Guoqiang, Haifeng, Jinlong, Yunfei, Zeyu, Bin, Gang, Tao, Hao`,
  `Wang, Li, Zhang, Liu, Chen, Yang, Huang, Zhao, Wu, Zhou, Xu, Sun, Ma, Zhu, Hu, Guo, He, Lin, Gao, Luo, Zheng, Liang,
   Xie, Song, Tang, Han, Feng, Deng, Cao, Peng, Zeng, Xiao, Tian, Dong, Pan, Yuan, Cai, Jiang, Yu, Du, Ye, Cheng, Wei,
   Su, Lu, Ding, Ren, Shen, Yao, Cui, Zhong, Tan, Fan, Jin, Shi, Liao, Jia, Xia, Fu, Fang, Zou, Xiong, Bai, Meng, Qin`,
);

export const TAIWANESE = tradition(
  `Yu-Hsuan, Po-Han, Chih-Hao, Tsung-Han, Kuan-Yu, Cheng-En, Yi-Chen, Sheng-Wei, Po-Yu, Chia-Hao, Kai-Hsiang,
   Hung-Chih, Ming-Che, Tzu-Hao, Yen-Ting, Jui-Yang, Hao-Yu, Wei-Chen, Chun-Hao, Shih-Wei`,
  `Chen, Lin, Huang, Chang, Lee, Wang, Wu, Liu, Tsai, Yang, Hsu, Cheng, Hsieh, Kuo, Hung, Chiu, Tseng, Liao, Lai, Chou,
   Yeh, Su, Chuang, Lu, Chiang, Ho, Hsiao, Lo, Kao, Chien`,
);

export const HONG_KONG = tradition(
  `Ka Ho, Chun Hei, Tsz Kin, Ho Yin, Wai Kit, Chi Hang, Lok Hin, Cheuk Hei, Pak Hei, Tsz Chun, Kwan Ho, Man Ho,
   Siu Fung, Yat Long, King Fung, Chak Man, Ka Chun, Tsz Hin, Wing Hong, Kin Wai`,
  `Chan, Wong, Leung, Lee, Cheung, Lau, Ng, Ho, Lam, Yeung, Tang, Kwok, Chow, Yip, Tsang, Fung, Tse, Cheng, Kwan, Mak,
   Poon, Tam, Lai, Chu, Yuen, Hui, Siu, Au, Choi, So`,
);

export const THAI = tradition(
  `Thanakhan, Phuchong, Nattapon, Kittipong, Anuchit, Chanon, Krit, Natthawut, Phuwadon, Thanawat, Worawut, Apisit,
   Jirayu, Kantapon, Pattarapol, Ratchanon, Siwakorn, Teerapat, Wichai, Pongsakorn, Somchai, Adisak`,
  `Srisuk, Chaiyasit, Boonmee, Saelim, Suwannarat, Wongsa, Kaewmanee, Phromma, Thongchai, Srisai, Saetang, Khamphan,
   Inthachai, Phetcharat, Sukprasert, Jaidee, Kongthong, Moonsan, Nakprasit, Somboon, Yodkaew, Rattanaporn, Chaiwong,
   Bunmee`,
);

// Malajer bruger faderens navn som efternavn.
export const MALAY = tradition(
  `Akmal, Faiz, Amir, Hakim, Haziq, Irfan, Izzat, Syafiq, Danial, Afiq, Firdaus, Luqman, Adib, Azri, Fadhil, Hafiz,
   Imran, Nur Aiman, Muhammad Faris, Zulhelmi, Shahrul, Ariff`,
  `Abdullah, Ismail, Ibrahim, Hassan, Othman, Zakaria, Yusof, Rahman, Razak, Hashim, Mohamad, Salleh, Jaafar, Ramli,
   Osman, Ahmad, Sulaiman, Abu Bakar, Kamaruddin, Zainal, Rosli, Latif, Daud, Johari`,
);

export const INDONESIAN = tradition(
  `Agung, Andi, Bagus, Dimas, Eko, Fajar, Galih, Hendra, Ilham, Jefri, Krisna, Rizky, Satria, Teguh, Wahyu, Yogi, Arif,
   Bayu, Dwi, Reza, Aditya, Gilang, Rendy, Bima`,
  `Santoso, Wijaya, Saputra, Pratama, Nugroho, Setiawan, Hidayat, Kurniawan, Susanto, Wibowo, Gunawan, Suryadi, Purnomo,
   Hartono, Siregar, Nasution, Firmansyah, Ramadhan, Maulana, Prasetyo, Utomo, Kusuma, Permana, Yulianto, Cahyono,
   Handoko, Rahman, Simanjuntak`,
);

export const FILIPINO = tradition(
  `Mark, John Paul, Jonel, Ronald, Jerry, George, Ryan, Rustom, Joey, Christian, Angelo, Carlo, Jericho, Joshua, Kyle,
   Miguel, Nathaniel, Paolo, Rafael, Vincent, Ariel, Daniel, Emmanuel, Francis`,
  `Santos, Reyes, Cruz, Bautista, Ocampo, Garcia, Mendoza, Torres, Castillo, Flores, Villanueva, Ramos, Castro, Rivera,
   Aquino, Navarro, Salazar, Mercado, Dela Cruz, De Guzman, Del Rosario, Dizon, Manalo, Pascual, Soriano, Tolentino,
   Valdez, Lim`,
);

// Slægtsnavnet er efternavnet; mellemnavn og kaldenavn hører sammen og står som fornavn.
export const VIETNAMESE = tradition(
  `Văn Hùng, Minh Tuấn, Quốc Bảo, Đức Anh, Thanh Tùng, Trọng Nhân, Hoàng Long, Gia Huy, Hữu Phúc, Ngọc Sơn, Việt Cường,
   Quang Huy, Thành Đạt, Tuấn Kiệt, Xuân Trường, Công Minh, Duy Khánh, Anh Khoa, Minh Quân, Hải Đăng`,
  `Nguyễn, Trần, Lê, Phạm, Hoàng, Huỳnh, Phan, Vũ, Võ, Đặng, Bùi, Đỗ, Hồ, Ngô, Dương, Lý, Trương, Đinh, Mai, Lâm, Tô,
   Đoàn`,
);

export const INDIAN = tradition(
  `Naman, Arvind, Dilawar, Dinesh, Krishna, Arjun, Rohan, Vishal, Harsh, Aditya, Karan, Rahul, Sahil, Abhinav, Ankit,
   Deepak, Gaurav, Nikhil, Pranav, Suresh, Vikram, Yash, Aryan, Ishaan, Manish, Varun`,
  `Singh, Kumar, Sharma, Patel, Yadav, Nayak, Gowda, Reddy, Rao, Nair, Menon, Das, Ghosh, Chauhan, Verma, Gupta, Joshi,
   Bisht, Rathore, Thakur, Choudhary, Panwar, Saini, Gill, Pawar, Patil, Jadhav, Iyer`,
);
