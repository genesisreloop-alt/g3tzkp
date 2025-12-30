import { PeerContact, PeerContactAddRequest, OperatorProfile } from '../types/peer';
import { g3tzkpService } from './G3TZKPService';
import { operatorProfileService } from './OperatorProfileService';

type ContactChangeHandler = (contacts: PeerContact[]) => void;

class PeerContactService {
  private storageKey = 'g3tzkp-peer-contacts';
  private contacts: Map<string, PeerContact> = new Map();
  private peerProfiles: Map<string, OperatorProfile> = new Map();
  private changeHandlers: Set<ContactChangeHandler> = new Set();

  async initialize(): Promise<void> {
    await this.loadContacts();
    
    g3tzkpService.onPeerConnect((peer) => {
      this.handlePeerConnected(peer.peerId);
    });

    g3tzkpService.onPeerDisconnect((peer) => {
      this.handlePeerDisconnected(peer.peerId);
    });

    g3tzkpService.onMessage((from, content, type) => {
      if (type === 'PRESENCE') {
        const profile = operatorProfileService.handleIncomingProfileMessage(from, content);
        if (profile) {
          this.updatePeerProfile(profile);
        }
      }
    });
  }

  async addContact(request: PeerContactAddRequest): Promise<PeerContact> {
    if (!request.peerId || request.peerId.length < 10) {
      throw new Error('Invalid peer ID');
    }

    if (!request.contactName || request.contactName.trim().length === 0) {
      throw new Error('Contact name is required');
    }

    if (this.contacts.has(request.peerId)) {
      throw new Error('Contact already exists');
    }

    const contact: PeerContact = {
      peerId: request.peerId,
      contactName: request.contactName.trim(),
      addedAt: Date.now(),
      isFavorite: false,
      unreadCount: 0,
      connectionStatus: 'disconnected'
    };

    this.contacts.set(request.peerId, contact);
    await this.saveContacts();
    this.notifyHandlers();

    await operatorProfileService.requestProfileFromPeer(request.peerId);

    try {
      const offer = await g3tzkpService.createConnectionOffer();
      const offerMessage = {
        type: 'CONNECTION_OFFER',
        offer,
        timestamp: Date.now()
      };
      await g3tzkpService.sendMessage(request.peerId, JSON.stringify(offerMessage));
    } catch (error) {
      console.error('Failed to send connection offer:', error);
    }

    return contact;
  }

  async removeContact(peerId: string): Promise<boolean> {
    const deleted = this.contacts.delete(peerId);
    if (deleted) {
      this.peerProfiles.delete(peerId);
      await this.saveContacts();
      this.notifyHandlers();
      g3tzkpService.disconnect(peerId);
    }
    return deleted;
  }

  async updateContactName(peerId: string, contactName: string): Promise<void> {
    const contact = this.contacts.get(peerId);
    if (!contact) {
      throw new Error('Contact not found');
    }

    if (contactName.trim().length === 0) {
      throw new Error('Contact name cannot be empty');
    }

    contact.contactName = contactName.trim();
    await this.saveContacts();
    this.notifyHandlers();
  }

  async toggleFavorite(peerId: string): Promise<void> {
    const contact = this.contacts.get(peerId);
    if (!contact) {
      throw new Error('Contact not found');
    }

    contact.isFavorite = !contact.isFavorite;
    await this.saveContacts();
    this.notifyHandlers();
  }

  async markAsRead(peerId: string): Promise<void> {
    const contact = this.contacts.get(peerId);
    if (!contact) return;

    contact.unreadCount = 0;
    await this.saveContacts();
    this.notifyHandlers();
  }

  incrementUnreadCount(peerId: string): void {
    const contact = this.contacts.get(peerId);
    if (!contact) return;

    contact.unreadCount++;
    contact.lastMessageAt = Date.now();
    this.saveContacts();
    this.notifyHandlers();
  }

  getContact(peerId: string): PeerContact | undefined {
    return this.contacts.get(peerId);
  }

  getAllContacts(): PeerContact[] {
    return Array.from(this.contacts.values()).sort((a, b) => {
      if (a.isFavorite !== b.isFavorite) {
        return a.isFavorite ? -1 : 1;
      }
      return (b.lastMessageAt || b.addedAt) - (a.lastMessageAt || a.addedAt);
    });
  }

  getFavoriteContacts(): PeerContact[] {
    return Array.from(this.contacts.values())
      .filter(c => c.isFavorite)
      .sort((a, b) => (b.lastMessageAt || b.addedAt) - (a.lastMessageAt || a.addedAt));
  }

  getConnectedContacts(): PeerContact[] {
    return Array.from(this.contacts.values())
      .filter(c => c.connectionStatus === 'connected');
  }

  getPeerProfile(peerId: string): OperatorProfile | undefined {
    return this.peerProfiles.get(peerId);
  }

  getContactDisplayName(peerId: string): string {
    const contact = this.contacts.get(peerId);
    if (contact) {
      return contact.contactName;
    }

    const profile = this.peerProfiles.get(peerId);
    if (profile) {
      return profile.displayName;
    }

    return `Peer-${peerId.substring(3, 11)}`;
  }

  subscribe(handler: ContactChangeHandler): () => void {
    this.changeHandlers.add(handler);
    handler(this.getAllContacts());
    
    return () => {
      this.changeHandlers.delete(handler);
    };
  }

  private async handlePeerConnected(peerId: string): Promise<void> {
    const contact = this.contacts.get(peerId);
    if (contact) {
      contact.connectionStatus = 'connected';
      await this.saveContacts();
      this.notifyHandlers();
      
      await operatorProfileService.requestProfileFromPeer(peerId);
    }
  }

  private async handlePeerDisconnected(peerId: string): Promise<void> {
    const contact = this.contacts.get(peerId);
    if (contact) {
      contact.connectionStatus = 'disconnected';
      await this.saveContacts();
      this.notifyHandlers();
    }
  }

  private updatePeerProfile(profile: OperatorProfile): void {
    this.peerProfiles.set(profile.peerId, profile);
    
    const contact = this.contacts.get(profile.peerId);
    if (contact) {
      contact.operatorProfile = profile;
      this.saveContacts();
      this.notifyHandlers();
    }
  }

  private async loadContacts(): Promise<void> {
    try {
      const stored = localStorage.getItem(this.storageKey);
      if (stored) {
        const contactsArray: PeerContact[] = JSON.parse(stored);
        this.contacts = new Map(contactsArray.map(c => [c.peerId, c]));
      }
    } catch (error) {
      console.error('Failed to load contacts:', error);
      this.contacts = new Map();
    }
  }

  private async saveContacts(): Promise<void> {
    try {
      const contactsArray = Array.from(this.contacts.values());
      localStorage.setItem(this.storageKey, JSON.stringify(contactsArray));
    } catch (error) {
      console.error('Failed to save contacts:', error);
    }
  }

  private notifyHandlers(): void {
    const contacts = this.getAllContacts();
    this.changeHandlers.forEach(handler => handler(contacts));
  }
}

export const peerContactService = new PeerContactService();
