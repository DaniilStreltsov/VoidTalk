importScripts('https://www.gstatic.com/firebasejs/10.9.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.9.0/firebase-messaging-compat.js');

// Listen for the config payload from the main app
self.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'FIREBASE_CONFIG') {
        firebase.initializeApp(event.data.config);
        const messaging = firebase.messaging();

        messaging.onBackgroundMessage((payload) => {
            console.log('[firebase-messaging-sw.js] Received background message ', payload);
            // Customize notification here
            const notificationTitle = payload.notification?.title || 'Incoming Call';
            const notificationOptions = {
                body: payload.notification?.body || 'Someone is calling you on VoidTalk.',
                icon: '/pwa-192x192.png',
                badge: '/mask-icon.svg',
                tag: 'call-notification', // Replace exisiting call notifications
                renotify: true, // Vibrate/sound again if same tag
                vibrate: [500, 200, 500, 200, 500],
                requireInteraction: true // Keep on screen until acknowledged
            };

            self.registration.showNotification(notificationTitle, notificationOptions);
        });
    }
});

self.addEventListener('notificationclick', function (event) {
    event.notification.close();
    // Focus or open the app when the notification is clicked
    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
            if (clientList.length > 0) {
                let client = clientList[0];
                for (let i = 0; i < clientList.length; i++) {
                    if (clientList[i].focused) {
                        client = clientList[i];
                    }
                }
                return client.focus();
            }
            return clients.openWindow('/');
        })
    );
});
