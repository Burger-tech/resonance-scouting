# Resonance USB sync: copies reports off tablets plugged into this computer.
# Built by install.sh on Linux; see resonance_usb.py.
FROM alpine:3.22
RUN apk add --no-cache android-tools python3
COPY resonance_usb.py /app/resonance_usb.py
ENTRYPOINT ["python3", "-u", "/app/resonance_usb.py"]
