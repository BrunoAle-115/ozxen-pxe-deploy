FROM alpine:3.20

RUN apk add --no-cache python3 py3-pip tftp-hpa stress-ng memtester curl

WORKDIR /sim
COPY pxe/sim-client/sim_pxe_boot.py /sim/sim_pxe_boot.py

CMD ["python3", "/sim/sim_pxe_boot.py"]
