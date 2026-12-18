import React, { createContext, useContext, useState, useEffect } from 'react';

const translations = {
  EN: {
    // Profile / Settings
    settings: 'Settings',
    profile: 'Profile',
    starred: 'Starred',
    displayName: 'Display Name',
    emailUniqueId: 'Email / Unique ID',
    saveChanges: 'Save Changes',
    saving: 'Saving…',
    language: 'Language',
    logOut: 'Log out',
    clickToChangeAvatar: 'Click to change avatar',
    noStarredYet: 'No starred messages yet',
    // Sidebar / Header
    search: 'Search',
    chats: 'Chats',
    pinned: 'Pinned',
    messages: 'Messages',
    newGroup: 'New Group',
    findUser: 'Find User',
    profileSettings: 'Profile Settings',
    darkMode: 'Dark Mode',
    lightMode: 'Light Mode',
    delete: 'Delete',
    select: 'Select',
    selected: 'selected',
    cancel: 'Cancel',
    clearHistory: 'Clear History',
    today: 'Today',
    yesterday: 'Yesterday',
    // Call messages
    outgoingCall: 'Outgoing call',
    incomingCall: 'Incoming call',
    missedCall: 'Missed call',
    canceledCall: 'Canceled call',
    outgoingVideoCall: 'Outgoing video call',
    incomingVideoCall: 'Incoming video call',
    missedVideoCall: 'Missed video call',
    // Chat
    typeMessage: 'Type a message…',
    selectConversation: 'Select a conversation',
    selectConversationSub: 'Search for someone new or pick up where you left off.',
    voiceMessage: 'Voice Message',
    call: 'Call',
    typing: 'typing…',
    // Search / Group
    findUsers: 'Find Users',
    userSearchPlaceholder: 'Username, Email, or Phone...',
    noUsersFound: 'No users found.',
    searchFailed: 'Search failed.',
    groupName: 'Group Name',
    groupNamePlaceholder: 'E.g. Void Explorers',
    selectedMembers: 'Selected Members',
    searchUsersToAdd: 'Search users to add...',
    find: 'Find',
    yourContacts: 'Your contacts',
    createGroup: 'Create Group',
    add: 'Add',
    backToChats: 'Back to Chats',
    // Chat
    selectChat: 'Select a conversation to start messaging or search for someone new.',
    // Telegram-style UI
    newMessage: 'New Message',
    addMembers: 'Add Members',
    next: 'Next',
    create: 'Create',
    members: 'members',
    searchPeople: 'Search by name or @username',
    searchChatsPeople: 'Search',
    contacts: 'Contacts',
    globalSearch: 'Global search',
    noResults: 'No results',
    typeToSearch: 'Type at least 2 characters to find people',
    nightMode: 'Night Mode',
    savedMessages: 'Saved Messages',
    forward: 'Forward',
    forwardTo: 'Forward to…',
    forwardedFrom: 'Forwarded from',
    copy: 'Copy',
    copyText: 'Copy Text',
    reply: 'Reply',
    pin: 'Pin',
    pinForEveryone: 'Pin for everyone',
    pinForMe: 'Pin for me',
    star: 'Add to Starred',
    unstar: 'Remove from Starred',
    copied: 'Copied',
    deleteChat: 'Delete chat',
    groupNameHint: 'Enter group name',
    groupPhoto: 'Set group photo',
    menu: 'Menu',
    newChat: 'New chat',
    muteNotifications: 'Mute notifications',
    unmuteNotifications: 'Unmute notifications',
    groupInfo: 'Group info',
    viewProfile: 'View profile',
    blockUser: 'Block user',
    unblockUser: 'Unblock user',
    report: 'Report',
    searchInChat: 'Search',
    // Auth
    signIn: 'Sign in',
    signUp: 'Sign up',
  },
  RU: {
    // Profile / Settings
    settings: 'Настройки',
    profile: 'Профиль',
    starred: 'Избранное',
    displayName: 'Имя пользователя',
    emailUniqueId: 'Email / Уникальный ID',
    saveChanges: 'Сохранить',
    saving: 'Сохранение…',
    language: 'Язык',
    logOut: 'Выйти',
    clickToChangeAvatar: 'Нажмите для смены аватара',
    noStarredYet: 'Нет избранных сообщений',
    // Sidebar / Header
    search: 'Поиск',
    chats: 'Чаты',
    pinned: 'Закреплённые',
    messages: 'Сообщения',
    newGroup: 'Новая группа',
    findUser: 'Найти пользователя',
    profileSettings: 'Настройки профиля',
    darkMode: 'Тёмная тема',
    lightMode: 'Светлая тема',
    delete: 'Удалить',
    select: 'Выбрать',
    selected: 'выбрано',
    cancel: 'Отмена',
    clearHistory: 'Очистить историю',
    today: 'Сегодня',
    yesterday: 'Вчера',
    // Call messages
    outgoingCall: 'Исходящий звонок',
    incomingCall: 'Входящий звонок',
    missedCall: 'Пропущенный звонок',
    canceledCall: 'Отменённый звонок',
    outgoingVideoCall: 'Исходящий видеозвонок',
    incomingVideoCall: 'Входящий видеозвонок',
    missedVideoCall: 'Пропущенный видеозвонок',
    // Chat
    typeMessage: 'Написать сообщение…',
    selectConversation: 'Выберите чат',
    selectConversationSub: 'Найдите нового собеседника или продолжите общение.',
    voiceMessage: 'Голосовое сообщение',
    call: 'Звонок',
    typing: 'печатает…',
    // Search / Group
    findUsers: 'Поиск пользователей',
    userSearchPlaceholder: 'Имя, Email или телефон...',
    noUsersFound: 'Пользователи не найдены.',
    searchFailed: 'Ошибка поиска.',
    groupName: 'Название группы',
    groupNamePlaceholder: 'Напр: Исследователи Войда',
    selectedMembers: 'Выбранные участники',
    searchUsersToAdd: 'Поиск участников...',
    find: 'Найти',
    yourContacts: 'Ваши контакты',
    createGroup: 'Создать группу',
    add: 'Добавить',
    backToChats: 'Назад к чатам',
    // Chat
    selectChat: 'Выберите чат, чтобы начать общение, или найдите кого-то нового.',
    // Telegram-style UI
    newMessage: 'Новое сообщение',
    addMembers: 'Добавить участников',
    next: 'Далее',
    create: 'Создать',
    members: 'участников',
    searchPeople: 'Поиск по имени или @username',
    searchChatsPeople: 'Поиск',
    contacts: 'Контакты',
    globalSearch: 'Глобальный поиск',
    noResults: 'Ничего не найдено',
    typeToSearch: 'Введите минимум 2 символа для поиска людей',
    nightMode: 'Ночной режим',
    savedMessages: 'Избранное',
    forward: 'Переслать',
    forwardTo: 'Переслать…',
    forwardedFrom: 'Переслано от',
    copy: 'Копировать',
    copyText: 'Копировать текст',
    reply: 'Ответить',
    pin: 'Закрепить',
    pinForEveryone: 'Закрепить для всех',
    pinForMe: 'Закрепить для себя',
    star: 'В избранное',
    unstar: 'Убрать из избранного',
    copied: 'Скопировано',
    deleteChat: 'Удалить чат',
    groupNameHint: 'Введите название группы',
    groupPhoto: 'Фото группы',
    menu: 'Меню',
    newChat: 'Новый чат',
    muteNotifications: 'Отключить уведомления',
    unmuteNotifications: 'Включить уведомления',
    groupInfo: 'Информация о группе',
    viewProfile: 'Профиль',
    blockUser: 'Заблокировать',
    unblockUser: 'Разблокировать',
    report: 'Пожаловаться',
    searchInChat: 'Поиск',
    // Auth
    signIn: 'Войти',
    signUp: 'Зарегистрироваться',
  }
};

const LanguageContext = createContext({
  lang: 'EN',
  setLang: () => {},
  t: (key) => key,
});

export function LanguageProvider({ children }) {
  const [lang, setLangState] = useState(() => {
    try { return localStorage.getItem('voidtalk-lang') || 'EN'; } catch { return 'EN'; }
  });

  const setLang = (newLang) => {
    setLangState(newLang);
    try { localStorage.setItem('voidtalk-lang', newLang); } catch {}
  };

  const t = (key) => translations[lang]?.[key] ?? translations['EN']?.[key] ?? key;

  return (
    <LanguageContext.Provider value={{ lang, setLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
