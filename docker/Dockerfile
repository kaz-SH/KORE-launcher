FROM node:22-alpine

LABEL org.opencontainers.image.source="https://github.com/kaz-SH/KORE-launcher" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"

RUN apk add --no-cache openssh-server openssh-keygen openssh-sftp-server curl \
    && adduser -D -h /home/kore_sftp -s /sbin/nologin kore_sftp \
    && sed -i 's/^kore_sftp:!:/kore_sftp:*:/' /etc/shadow \
    && mkdir -p /srv/kore/serveur /etc/ssh/host_keys /home/kore_sftp/.ssh /keys /output \
    && chown root:root /srv/kore \
    && chmod 755 /srv/kore \
    && chown -R kore_sftp:kore_sftp /home/kore_sftp/.ssh \
    && chmod 700 /home/kore_sftp/.ssh

COPY sshd_config /etc/ssh/sshd_config
COPY seal-kore.js /usr/local/bin/seal-kore.js
COPY keepalive.js /usr/local/bin/keepalive.js
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

# Garantir des fins de ligne LF même si le dépôt a été cloné sous Windows (CRLF)
RUN sed -i 's/\r$//' /etc/ssh/sshd_config /usr/local/bin/seal-kore.js /usr/local/bin/keepalive.js /usr/local/bin/entrypoint.sh \
    && chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/keepalive.js

EXPOSE 22

VOLUME ["/srv/kore/serveur", "/etc/ssh/host_keys", "/keys", "/output"]

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
